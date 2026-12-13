import type { PrivateClient, PositionRow, AlgoRow } from '../exchange/private.js';
import type { PlanStore, StoredPlan } from '../commands/planStore.js';
import type { TradePlan } from '../rules/plan.js';
import type { AlertBus } from '../alerts.js';
import type { KillSwitch } from './killSwitch.js';
import type { Journal } from '../journal.js';
import type { ClassifiedEvent } from './classifier.js';
import { PlanStateMachine } from './stateMachine.js';
import type { MonitorAction } from './stateMachine.js';
import { beSl, trailSl, isBetterSl, checkpointHours, checkpointStructureAt, shouldPartial, TRAIL_MIN_R, type TrailMarket } from './exits.js';
import { canExtendPlan } from './extension.js';
import { recordTradeClosed } from './tradeRecord.js';
import { roundPrice } from './filters.js';
import { logger } from '../util/logger.js';

/** A-03: decisions use last/closed bar; mark is only for liquidation distance. */
export type PriceBasis = 'last' | 'closed15m' | 'mark';

export interface MonitorPrice {
  last: number;
  closed15m?: { closeTime: number; close: number } | null;
}

export type AlgoRole = 'sl' | 'tp1' | 'tp2';

/** TP1 fill probe interval: userTrades is a heavier call than openAlgos. */
const TP1_PROBE_MS = 60_000;

/**
 * Protection is identified by role, not by an exact clientAlgoId. A BE/trail
 * move replaces `planId-sl` with `planId-sl-v2`, `-sl-v3`, …; matching the
 * literal `-sl` made the monitor report a missing SL while it was protecting.
 */
export const roleOfAlgo = (planId: string, plan: TradePlan, algo: AlgoRow): AlgoRole | null => {
  const id = algo.clientAlgoId ?? '';
  if (id === `${planId}-sl` || id.startsWith(`${planId}-sl-`)) return 'sl';
  if (id === `${planId}-tp1`) return 'tp1';
  if (id === `${planId}-tp2`) return 'tp2';
  if (!id) {
    if (algo.orderType === 'STOP_MARKET' && algo.closePosition) return 'sl';
    if (algo.orderType === 'TAKE_PROFIT_MARKET') {
      const trigger = Number(algo.triggerPrice);
      if (Number.isFinite(trigger)) {
        return Math.abs(trigger - plan.tp1) <= Math.abs(trigger - plan.tp2) ? 'tp1' : 'tp2';
      }
    }
  }
  return null;
};

/** A replacement SL needs a fresh clientAlgoId; `-sl-v2`, `-sl-v3`, … */
export const nextSlAlgoId = (planId: string, currentId?: string): string => {
  const match = currentId ? /-sl-v(\d+)$/.exec(currentId) : null;
  const version = match ? Number(match[1]) + 1 : 2;
  return `${planId}-sl-v${version}`.slice(0, 32);
};

/** Binance rejects a trigger off its price grid with -1111 / "Precision is over…". */
export const isPrecisionError = (error: unknown): boolean =>
  /-1111|precision/i.test(error instanceof Error ? error.message : String(error));

/**
 * Round to a coarser grid *away from the market*: a long stop floors (wider),
 * a short stop ceils (wider). Rounding must never tighten a stop by accident.
 */
export const coarsen = (value: number, step: number, side: number): number => {
  if (!(step > 0)) return value;
  const factor = side === 1 ? Math.floor(value / step) : Math.ceil(value / step);
  return Number((factor * step).toFixed(10));
};

export interface MonitorDeps {
  client: PrivateClient;
  plans: PlanStore;
  alerts: AlertBus;
  killSwitch: KillSwitch;
  now?: () => number;
  intervalMs?: number;
  checkpointMs?: number;
  journal?: Journal;
  /** DATA_ENV price snapshot: last trade + last closed 15m bar. */
  price?: (symbol: string) => Promise<MonitorPrice | null>;
  /** C-02/C-03: shadow detector; it must never place/cancel an order. */
  detect?: (plan: TradePlan) => Promise<ClassifiedEvent | null>;
  /** Throttle the detector: it reads closed bars, so 15s sampling buys nothing. */
  detectEveryMs?: number;
  /** D-01: when false (default), classifications are logged but never acted on. */
  actionsEnabled?: boolean;
  /** D-02: Donchian20/ATR1h for trailing after TP1. */
  market?: (symbol: string) => Promise<TrailMarket | null>;
  /** EXEC_ENV price tick: moved SL triggers must sit on the symbol grid. */
  tickSize?: (symbol: string) => Promise<number | null>;
  /** D2-only checkpoint: cut when structure breaks (closed 15m) or R < -hardR. */
  checkpointStructure?: boolean;
  checkpointHardR?: number;
  /** D-04: AI on-event; informational, code still owns the action. */
  aiOnEvent?: (plan: TradePlan, event: ClassifiedEvent) => Promise<{ action: MonitorAction; reason: string; fallback: boolean }>;
}

export interface MonitorTickResult {
  skipped: boolean;
  mode: 'full' | 'protection_only';
  checked: number;
  actions: string[];
  alerts: number;
  /** Set when the exchange poll failed; the next attempt is backed off. */
  error?: string;
}

export function rFromPrice(plan: TradePlan, price: number): number {
  const distance = Math.abs(plan.entry - plan.sl);
  if (!(distance > 0) || !(price > 0)) return 0;
  return plan.side === 1 ? (price - plan.entry) / distance : (plan.entry - price) / distance;
}

/** TP1 needs both last and the closed 15m bar on the same side of the trigger. */
export function isTp1Hit(plan: TradePlan, price: number, closed15m?: { close: number } | null): boolean {
  const lastHit = plan.side === 1 ? price >= plan.tp1 : price <= plan.tp1;
  if (!lastHit || !closed15m) return false;
  return plan.side === 1 ? closed15m.close >= plan.tp1 : closed15m.close <= plan.tp1;
}

export function liquidationDistanceAtr(mark: number, liquidation: number, atr1h: number): number {
  if (!(mark > 0) || !(liquidation > 0) || !(atr1h > 0)) return Infinity;
  return Math.abs(mark - liquidation) / atr1h;
}

export class Monitor {
  private timer: NodeJS.Timeout | null = null;
  private lastTickAt = 0;
  /**
   * Plans whose TP1 was actually filled by the exchange. A touched level is not
   * a fill: arming BE/trail on a touch locks 0.2R while nothing was sold.
   */
  private readonly tp1Filled = new Set<string>();
  /** Last TP1 fill probe per plan; userTrades is heavier than openAlgos. */
  private readonly tp1ProbeAt = new Map<string, number>();
  /** Consecutive ticks a plan looked unprotected; one bad snapshot is not proof. */
  private readonly missingTicks = new Map<string, number>();
  /** Plans whose current protection set is complete; used to clear stale alerts once. */
  private readonly sltpHealthy = new Set<string>();
  private readonly eventSeen = new Set<string>();
  private readonly stateMachines = new Map<string, PlanStateMachine>();
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly checkpointOverrideMs: number | null;
  private readonly detectEveryMs: number;
  private readonly lastDetectAt = new Map<string, number>();
  private readonly deferredCheckpoints = new Set<string>();
  /** Symbols whose stale ORPHAN_POSITION warning was already cleared this process. */
  private readonly orphanAcked = new Set<string>();
  /** After a failed SL move, do not cancel/restore protection again until this time. */
  private readonly slRetryAt = new Map<string, number>();
  private readonly checkpointStructureEnabled: boolean;
  private readonly checkpointHardR: number;
  /** One-shot warning when the checkpoint cannot read a fresh structure bar. */
  private readonly structureDeferred = new Set<string>();
  /** Exchange poll backoff: a banned/flaky REST endpoint must not be hammered. */
  private consecutiveFailures = 0;
  private backoffUntil = 0;
  private lastError: string | null = null;
  /** A slow exchange poll must not overlap the next interval tick. */
  private ticking = false;

  constructor(private readonly deps: MonitorDeps) {
    this.now = deps.now ?? Date.now;
    this.intervalMs = deps.intervalMs ?? 15_000;
    this.checkpointOverrideMs = deps.checkpointMs ?? null;
    this.detectEveryMs = Math.max(0, deps.detectEveryMs ?? 60_000);
    this.checkpointStructureEnabled = deps.checkpointStructure ?? true;
    this.checkpointHardR = Math.max(0, deps.checkpointHardR ?? 0.5);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // A failed API poll must never become an unhandled rejection that kills the process.
      this.tick().catch((error: unknown) => logger.warn('monitor_tick_failed', { error }));
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): { running: boolean; lastTickAt: number } {
    return { running: Boolean(this.timer), lastTickAt: this.lastTickAt };
  }

  /** F-07: per-plan monitor state for the Positions page. */
  snapshot(): Array<{ planId: string; symbol: string; state: string; cooldownUntil: number; lastClassification: string | null; lastAction: string; lastReason: string }> {
    return [...this.stateMachines.entries()].flatMap(([planId, machine]) => {
      const stored = this.deps.plans.get(planId);
      if (!stored) return [];
      const current = machine.current();
      return [{
        planId,
        symbol: stored.plan.symbol,
        state: current.state,
        cooldownUntil: current.cooldownUntil,
        lastClassification: current.lastClassification,
        lastAction: current.lastAction,
        lastReason: current.lastReason
      }];
    });
  }

  async tick(): Promise<MonitorTickResult> {
    const mode: 'full' | 'protection_only' = this.deps.killSwitch.status().enabled ? 'protection_only' : 'full';
    if (this.ticking) {
      return { skipped: true, mode, checked: 0, actions: [], alerts: 0, error: this.lastError ?? undefined };
    }
    this.ticking = true;
    try {
      return await this.runTick(mode);
    } finally {
      this.ticking = false;
    }
  }

  private async runTick(mode: 'full' | 'protection_only'): Promise<MonitorTickResult> {
    // C-01: kill switch stops new entries, not protection. It never disables SL/TP checks.
    const now = this.now();
    if (now < this.backoffUntil) {
      return { skipped: true, mode, checked: 0, actions: [], alerts: 0, error: this.lastError ?? undefined };
    }
    this.lastTickAt = now;
    let positions: PositionRow[];
    try {
      positions = await this.deps.client.getPositions();
    } catch (error) {
      // Demo REST is flaky from the VPS (IP ban / timeouts). Back off instead of
      // firing a doomed request every 15s; exchange-side SL/TP still protects.
      this.consecutiveFailures += 1;
      const retryInMs = Math.min(120_000, 15_000 * 2 ** Math.min(this.consecutiveFailures - 1, 3));
      this.backoffUntil = now + retryInMs;
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.warn('monitor_tick_failed', { error, attempt: this.consecutiveFailures, retryInMs });
      return { skipped: true, mode, checked: 0, actions: [], alerts: 0, error: this.lastError };
    }
    this.consecutiveFailures = 0;
    this.backoffUntil = 0;
    this.lastError = null;
    const actions: string[] = [];
    let alerts = 0;
    // Algos already cancelled while reconciling a closed plan; the orphan sweep
    // below must not send a second DELETE for the same algo.
    const cancelledOrphans = new Set<number>();

    const livePlans = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_LIVE');
    // The demo API's all-symbol /openAlgoOrders endpoint intermittently returns
    // [] even though per-symbol orders exist. Fetch per symbol when the all-list
    // is empty; null means "unknown", not "no protection".
    let algos: AlgoRow[] = [];
    let algoMap: Map<string, AlgoRow[] | null> | null = null;
    try {
      algos = await this.deps.client.getOpenAlgos(undefined, { timeoutMs: 4_000, retries: 0 });
    } catch {
      algos = [];
    }
    if (!algos.length) {
      const symbols = new Set<string>([
        ...positions.map((row) => row.symbol),
        ...livePlans.map((plan) => plan.plan.symbol)
      ]);
      algoMap = new Map();
      await Promise.all([...symbols].map(async (symbol) => {
        try {
          algoMap!.set(symbol, await this.deps.client.getOpenAlgos(symbol, { timeoutMs: 15_000, retries: 0 }));
        } catch {
          algoMap!.set(symbol, null);
        }
      }));
      algos = [...algoMap.values()].flatMap((value) => value ?? []);
    }
    for (const stored of livePlans) {
      const position = positions.find((row) => row.symbol === stored.plan.symbol);
      if (!position) {
        // A position closed by hand (Binance UI) or by an exchange-side SL/TP
        // fill leaves the plan ENTERED_LIVE forever: it keeps consuming the
        // risk budget and the UI shows an orphan. Reconcile it here.
        // Grace period avoids racing the entry fill right after markLive.
        const enteredAt = stored.enteredAt ?? stored.createdAt;
        if (this.now() - enteredAt < 60_000) continue;
        if (mode === 'full') {
          for (const algo of algos.filter((row) => row.symbol === stored.plan.symbol)) {
            try {
              await this.deps.client.cancelAlgo(stored.plan.symbol, algo.algoId);
              cancelledOrphans.add(algo.algoId);
            } catch { /* orphan sweep retries */ }
          }
        }
        const tp1Hit = this.tp1Filled.has(stored.id) || Boolean(stored.tp1Filled);
        const closed = await this.deps.plans.cancel(stored.id, 'POSITION_CLOSED');
        this.tp1Filled.delete(stored.id);
        this.tp1ProbeAt.delete(stored.id);
        this.missingTicks.delete(stored.id);
        this.sltpHealthy.delete(stored.id);
        this.lastDetectAt.delete(stored.id);
        this.deferredCheckpoints.delete(stored.id);
        this.structureDeferred.delete(stored.id);
        this.stateMachines.delete(stored.id);
        this.slRetryAt.delete(stored.id);
        await this.deps.alerts.ack?.('SLTP_MISSING', stored.plan.symbol);
        if (closed) {
          await recordTradeClosed({
            journal: this.deps.journal,
            client: this.deps.client,
            stored,
            reason: 'AUTO',
            closedAt: this.now(),
            source: 'external',
            tp1Hit
          }).catch((error: unknown) => logger.warn('trade_record_failed', { planId: stored.id, error }));
          await this.deps.alerts.raise({
            severity: 'warn',
            kind: 'POSITION_CLOSED',
            symbol: stored.plan.symbol,
            message: `vị thế ${stored.plan.symbol} đã đóng bên ngoài → plan CANCELLED`,
            payload: { planId: stored.id }
          });
          actions.push(`POSITION_CLOSED ${stored.plan.symbol}`);
          alerts++;
        }
        continue;
      }
      const mapped = algoMap ? algoMap.get(stored.plan.symbol) : undefined;
      const algoKnown = algoMap ? mapped !== undefined && mapped !== null : true;
      const symbolAlgos = algoMap ? (mapped ?? []) : algos.filter((algo) => algo.symbol === stored.plan.symbol);
      const priceInfo = mode === 'full'
        ? await this.priceFor(stored.plan.symbol, position)
        : { price: 0, basis: 'mark' as const, closed15m: null };
      const { price, basis, closed15m } = priceInfo;

      // TP1 counts as filled only when the exchange says so: its algo vanished,
      // or a closing fill printed at/through the level. A touch alone (last +
      // closed 15m) must not arm BE — LINK 2026-12-13 was cut at 0.42R that way.
      if (mode === 'full') {
        const hasAlgoIds = symbolAlgos.some((algo) => Boolean(algo.clientAlgoId));
        const tp1Gone = hasAlgoIds && !symbolAlgos.some((algo) => roleOfAlgo(stored.id, stored.plan, algo) === 'tp1');
        if (tp1Gone) {
          await this.markTp1Filled(stored);
        } else if (!stored.tp1Filled && isTp1Hit(stored.plan, price, closed15m)) {
          const probedAt = this.tp1ProbeAt.get(stored.id) ?? 0;
          if (this.now() - probedAt >= TP1_PROBE_MS) {
            this.tp1ProbeAt.set(stored.id, this.now());
            if (await this.tp1FillQty(stored) > 0) await this.markTp1Filled(stored);
          }
        }
      }
      const tp1Hit = this.tp1Filled.has(stored.id) || Boolean(stored.tp1Filled);
      // After a real TP1 the expected protection is SL + TP2, not three algos.
      const expectedRoles: AlgoRole[] = tp1Hit ? ['sl', 'tp2'] : ['sl', 'tp1', 'tp2'];
      const hasAlgoIds = algoKnown && symbolAlgos.some((algo) => Boolean(algo.clientAlgoId));
      // Map every algo to its role; a `-sl-v2` is the SL, not a missing SL.
      const roleByAlgo = new Map<AlgoRow, AlgoRole>();
      for (const algo of symbolAlgos) {
        const role = roleOfAlgo(stored.id, stored.plan, algo);
        if (role) roleByAlgo.set(algo, role);
      }
      // A failed cancel can leave two SLs; two closePosition stops can close the
      // position twice. Keep the one closest to the current stop, cancel the rest.
      const slAlgos = symbolAlgos.filter((algo) => roleByAlgo.get(algo) === 'sl');
      let keptSl: AlgoRow | null = null;
      if (slAlgos.length > 1) {
        const target = stored.managedSl ?? stored.plan.sl;
        keptSl = slAlgos.reduce((best, algo) => {
          const bestDistance = Math.abs(Number(best.triggerPrice) - target);
          const distance = Math.abs(Number(algo.triggerPrice) - target);
          if (distance < bestDistance) return algo;
          if (distance === bestDistance && Number(algo.updateTime ?? algo.createTime ?? 0) > Number(best.updateTime ?? best.createTime ?? 0)) return algo;
          return best;
        });
        if (mode === 'full') {
          for (const algo of slAlgos) {
            if (algo.algoId === keptSl.algoId) continue;
            try {
              await this.deps.client.cancelAlgo(stored.plan.symbol, algo.algoId);
              cancelledOrphans.add(algo.algoId);
            } catch { /* the duplicate alert below retries */ }
          }
        }
        await this.deps.alerts.raise({
          severity: 'critical',
          kind: 'SL_DUPLICATE',
          symbol: stored.plan.symbol,
          message: `${slAlgos.length} SL algo; giữ ${keptSl.triggerPrice}, hủy ${slAlgos.length - 1}`,
          payload: { planId: stored.id, kept: keptSl.algoId, algoIds: slAlgos.map((algo) => algo.algoId) }
        });
        alerts++;
      }
      const identified = symbolAlgos.filter((algo) => {
        const role = roleByAlgo.get(algo);
        if (!role) return false;
        if (role === 'sl' && keptSl) return algo.algoId === keptSl.algoId;
        return true;
      });
      // Older API/mocks may not expose clientAlgoId — fall back to symbol count.
      const planAlgos = hasAlgoIds ? identified : symbolAlgos;
      if (algoKnown) {
        const presentRoles = new Set(identified.map((algo) => roleByAlgo.get(algo)).filter((role): role is AlgoRole => Boolean(role)));
        const missing = hasAlgoIds
          ? expectedRoles.filter((role) => !presentRoles.has(role))
          : expectedRoles.slice(planAlgos.length);
        if (missing.length > 0) {
          const present = expectedRoles.length - missing.length;
          // The demo endpoint intermittently returns a partial algo list. Two
          // consecutive ticks (30s) keep that noise out of a critical alert.
          const streak = (this.missingTicks.get(stored.id) ?? 0) + 1;
          this.missingTicks.set(stored.id, streak);
          if (streak >= 2) {
            await this.deps.alerts.raise({
              severity: 'critical',
              kind: 'SLTP_MISSING',
              symbol: stored.plan.symbol,
              message: `chỉ còn ${present}/${expectedRoles.length} algo (thiếu ${missing.join(',')})`,
              payload: { planId: stored.id, missing, streak }
            });
            this.sltpHealthy.delete(stored.id);
            alerts++;
          }
        } else if (!this.sltpHealthy.has(stored.id)) {
          this.missingTicks.delete(stored.id);
          // Protection is complete for the current stage (3 before TP1, 2 after).
          // Clear stale SLTP_MISSING alerts instead of leaving them unacked.
          await this.deps.alerts.ack?.('SLTP_MISSING', stored.plan.symbol);
          this.sltpHealthy.add(stored.id);
        }
      }

      // D-02: BE and trail are armed by a *filled* TP1, never by a touch.
      // A trail needs R >= 1: below that the BE stop is already the best lock,
      // and a tight trail just hands the move back on the first bounce.
      if (algoKnown && mode === 'full' && tp1Hit) {
        const atr = stored.plan.atrPct ? (stored.plan.atrPct / 100) * stored.plan.entry : Math.abs(stored.plan.entry - stored.plan.sl);
        const currentSl = stored.managedSl ?? stored.plan.sl;
        if (!stored.beMoved) {
          const next = beSl(stored.plan);
          if (isBetterSl(stored.plan, currentSl, next, atr)) {
            const moved = await this.moveSl(stored, planAlgos, next, price);
            if (moved) {
              stored.beMoved = true;
              await this.deps.plans.persistNow(stored).catch(() => { /* next move retries */ });
            }
          }
        }
        if (stored.beMoved && this.deps.market && rFromPrice(stored.plan, price) >= TRAIL_MIN_R) {
          const market = await this.deps.market(stored.plan.symbol).catch(() => null);
          if (market) {
            const sl = stored.managedSl ?? stored.plan.sl;
            const next = trailSl(stored.plan, sl, market);
            if (isBetterSl(stored.plan, sl, next, market.atr1h)) {
              await this.moveSl(stored, planAlgos, next, price);
            }
          }
        }
      }

      // Mark is only used to measure liquidation distance, never for R/TP1.
      const mark = Number(position.markPrice);
      const liquidation = Number(position.liquidationPrice);
      const atr1h = stored.plan.atrPct ? (stored.plan.atrPct / 100) * stored.plan.entry : 0;
      if (liquidationDistanceAtr(mark, liquidation, atr1h) < 0.5) {
        await this.deps.alerts.raise({
          severity: 'critical', kind: 'LIQUIDATION_NEAR', symbol: stored.plan.symbol,
          message: `mark ${mark} cách thanh lý ${liquidation} < 0,5 ATR1h`,
          payload: { planId: stored.id, mark, liquidation, atr1h }
        });
        alerts++;
      }

      // C-02/C-03: shadow event detector. Journal/alert only; never close or move SL.
      // It reads closed bars, so running it every 15s only burns exchange weight.
      const detectAt = this.lastDetectAt.get(stored.id) ?? 0;
      const mayDetect = this.now() - detectAt >= this.detectEveryMs;
      if (this.deps.detect && mode === 'full' && mayDetect) {
        this.lastDetectAt.set(stored.id, this.now());
        try {
          const classified = await this.deps.detect(stored.plan);
          if (classified) {
            const machine = this.stateMachines.get(stored.id) ?? new PlanStateMachine();
            this.stateMachines.set(stored.id, machine);
            const decision = machine.transition({
              classification: classified.classification,
              confirmations: classified.confirmations,
              newsShock: false,
              ts: classified.ts
            }, this.now());
            let aiAction: MonitorAction | null = null;
            if (this.deps.aiOnEvent && classified.classification !== 'NOISE') {
              const ai = await this.deps.aiOnEvent(stored.plan, classified).catch(() => null);
              if (ai) aiAction = ai.action;
            }
            const key = `${stored.id}:${classified.ts}:${classified.classification}`;
            if (!this.eventSeen.has(key)) {
              this.eventSeen.add(key);
              await this.deps.journal?.append('monitor_event', {
                symbol: stored.plan.symbol,
                event_type: 'SWEEP',
                classification: classified.classification,
                confirmations: classified.confirmations,
                reasons: classified.reasons,
                wickAtr: classified.wickAtr,
                wickRatio: classified.wickRatio,
                closePosition: classified.closePosition,
                volumeRatio: classified.volumeRatio,
                taker15: classified.taker15,
                cvdDelta: classified.cvdDelta,
                oiDeltaPct: classified.oiDeltaPct,
                marketWide: classified.marketWide,
                news_id: classified.newsId,
                btc_state: classified.marketWide ? 'wick' : 'normal',
                state: decision.state,
                r_at_decision: rFromPrice(stored.plan, price),
                action: decision.action,
                ai_action: aiAction
              }, stored.id);
              if (classified.classification !== 'NOISE') {
                const kind = classified.classification === 'SWEEP_RECLAIM'
                  ? 'SWEEP_RECLAIM'
                  : classified.classification === 'REVERSAL_CONFIRMED'
                    ? 'REVERSAL'
                    : classified.classification;
                const severity = classified.classification === 'REVERSAL_CONFIRMED' || classified.classification === 'DATA_UNKNOWN' ? 'critical' : 'warn';
                await this.deps.alerts.raise({
                  severity,
                  kind,
                  symbol: stored.plan.symbol,
                  message: `${kind} ${stored.plan.symbol} (${classified.confirmations}/4)`,
                  payload: { planId: stored.id, classification: classified.classification, confirmations: classified.confirmations, reasons: classified.reasons, marketWide: classified.marketWide, newsId: classified.newsId }
                });
                actions.push(`${kind} ${stored.plan.symbol}`);
                alerts++;
              }
              if (this.deps.actionsEnabled) {
                if (decision.action === 'EXIT') {
                  await this.closePlan(stored, position, planAlgos, 'REVERSAL', price, basis, rFromPrice(stored.plan, price));
                  actions.push(`REVERSAL_EXIT ${stored.plan.symbol}`);
                  alerts++;
                  continue;
                }
                if (decision.action === 'HALF') {
                  const ok = await this.closePartial(stored, position, price, basis);
                  if (ok) {
                    actions.push(`MIXED_HALF ${stored.plan.symbol}`);
                    alerts++;
                  }
                }
              }
            }
          }
        } catch (error) {
          logger.warn('monitor_detector_failed', { symbol: stored.plan.symbol, error });
        }
      }

      // C-01: protection_only never closes a position or moves SL/TP.
      if (mode === 'full') {
        const now = this.now();
        const enteredAt = stored.enteredAt ?? stored.createdAt;
        const r = rFromPrice(stored.plan, price);
        if (now >= stored.plan.timeStop) {
          if (this.deps.actionsEnabled && !stored.extendedFrom && !tp1Hit) {
            const check = canExtendPlan(stored.plan);
            if (check.ok && check.hours) {
              const from = stored.plan.horizonHours;
              stored.plan.timeStop += (check.hours - from) * 3_600_000;
              stored.plan.horizonHours = check.hours;
              stored.extendedFrom = from;
              stored.extendedTo = check.hours;
              stored.extendedAt = now;
              void this.deps.journal?.append('plan_extended', {
                from, to: check.hours, timeStop: stored.plan.timeStop, priceBasis: basis
              }, stored.id);
              await this.deps.alerts.raise({
                severity: 'info', kind: 'PLAN_EXTENDED', symbol: stored.plan.symbol,
                message: `gia hạn ${stored.plan.symbol} ${from}h → ${check.hours}h`,
                payload: { planId: stored.id, from, to: check.hours }
              });
              actions.push(`EXTEND ${stored.plan.symbol} ${check.hours}h`);
              alerts++;
              continue;
            }
          }
          await this.closePlan(stored, position, planAlgos, 'TIME_STOP', price, basis, r);
          actions.push(`TIME_STOP ${stored.plan.symbol}`);
          alerts++;
          continue;
        }

        // A-04: record r@3h once, then decide from that value — never from a later tick.
        const checkpointMsForPlan = checkpointHours(stored.plan);
        const checkpointMs = this.checkpointOverrideMs ?? checkpointMsForPlan * 3_600_000;
        const checkpointLabel = `CHECKPOINT_${checkpointMsForPlan}H`;
        const checkpointDue = now - enteredAt >= checkpointMs;
        // A-03: mark is never a decision price. If the last/closed bar is
        // unavailable (IP ban, API outage), say so instead of silently skipping
        // the checkpoint forever — that would drop the discipline entirely.
        if (checkpointDue && basis === 'mark' && !this.deferredCheckpoints.has(stored.id)) {
          this.deferredCheckpoints.add(stored.id);
          await this.deps.alerts.raise({
            severity: 'warn', kind: 'CHECKPOINT_DEFERRED', symbol: stored.plan.symbol,
            message: `checkpoint ${stored.plan.symbol} bị hoãn: không có giá last/closed bar (mark không dùng để quyết định)`,
            payload: { planId: stored.id, checkpointAt: enteredAt + checkpointMs, now }
          });
          actions.push(`CHECKPOINT_DEFERRED ${stored.plan.symbol}`);
          alerts++;
        }
        if (checkpointDue && basis !== 'mark') {
          this.deferredCheckpoints.delete(stored.id);
          if (stored.plan.playbook === 'BOUNCE_RECLAIM') {
            if (this.deps.actionsEnabled && !stored.partialAtCheckpoint && r >= 0) {
              const confirmed = closed15m
                ? (stored.plan.side === 1 ? closed15m.close > stored.plan.entry : closed15m.close < stored.plan.entry)
                : false;
              if (shouldPartial(stored.plan, r, confirmed)) {
                const ok = await this.closePartial(stored, position, price, basis);
                if (ok) {
                  stored.partialAtCheckpoint = true;
                  actions.push(`PARTIAL_CHECKPOINT ${stored.plan.symbol}`);
                  alerts++;
                }
              }
            }
          } else if (stored.rAt3h === null) {
            const structure = this.checkpointStructureEnabled
              ? checkpointStructureAt(stored.plan, closed15m, now)
              : null;
            const hardFail = r < -this.checkpointHardR;
            if (structure?.broken === true || hardFail) {
              if (stored.rAt3h === null) this.deps.plans.recordRAt3h(stored.id, r);
              const rAt3h = stored.rAt3h ?? r;
              const trigger = structure?.broken ? 'structure' : 'hardR';
              await this.closePlan(stored, position, planAlgos, checkpointLabel, price, basis, rAt3h, {
                checkpoint: {
                  r: rAt3h,
                  broken: structure?.broken ?? null,
                  level: structure?.level ?? null,
                  buffer: structure?.buffer ?? null,
                  hardR: this.checkpointHardR,
                  trigger
                }
              });
              actions.push(`${checkpointLabel} ${stored.plan.symbol} ${trigger} R=${rAt3h.toFixed(2)}`);
              alerts++;
            } else if (!structure) {
              // No trustworthy closed bar / ATR: do not cut on R alone. Warn once
              // and retry on the next tick; SL/time-stop still protect.
              if (!this.structureDeferred.has(stored.id)) {
                this.structureDeferred.add(stored.id);
                await this.deps.alerts.raise({
                  severity: 'warn',
                  kind: 'CHECKPOINT_STRUCTURE_UNAVAILABLE',
                  symbol: stored.plan.symbol,
                  message: `checkpoint ${stored.plan.symbol} thiếu nến 15m/ATR; giữ lệnh, không cắt vì R`,
                  payload: { planId: stored.id, r, hardR: this.checkpointHardR }
                });
                actions.push(`CHECKPOINT_DEFERRED ${stored.plan.symbol}`);
                alerts++;
              }
            } else {
              if (stored.rAt3h === null) this.deps.plans.recordRAt3h(stored.id, r);
              this.structureDeferred.delete(stored.id);
            }
          }
        }
      }
    }

    const positionSymbols = new Set(positions.map((row) => row.symbol));
    const orphanSymbols = new Set(algos.filter((algo) => !positionSymbols.has(algo.symbol)).map((algo) => algo.symbol));
    for (const symbol of orphanSymbols) {
      const list = algos.filter((algo) => algo.symbol === symbol);
      // protection_only is read-only: report orphan algos, do not cancel them.
      if (mode === 'full') {
        for (const algo of list) {
          if (cancelledOrphans.has(algo.algoId)) continue;
          try { await this.deps.client.cancelAlgo(symbol, algo.algoId); } catch { /* ignore */ }
        }
      }
      await this.deps.alerts.raise({ severity: 'warn', kind: 'ORPHAN_ALGO', symbol, message: mode === 'full' ? `cancel ${list.length} algo mồ côi` : `phát hiện ${list.length} algo mồ côi (protection_only)`, payload: { count: list.length } });
      actions.push(`ORPHAN_ALGO ${symbol}`);
      alerts++;
    }

    for (const position of positions) {
      const managed = livePlans.some((plan) => plan.plan.symbol === position.symbol);
      if (!managed) {
        await this.deps.alerts.raise({ severity: 'info', kind: 'ORPHAN_POSITION', symbol: position.symbol, message: 'vị thế không do hệ thống mở', payload: { amt: position.positionAmt } });
        alerts++;
      } else if (!this.orphanAcked.has(position.symbol)) {
        // The position is managed again (plan hydrated/adopted): clear the stale
        // ORPHAN_POSITION warning instead of leaving it in the UI forever.
        this.orphanAcked.add(position.symbol);
        await this.deps.alerts.ack?.('ORPHAN_POSITION', position.symbol);
      }
    }

    return { skipped: false, mode, checked: positions.length, actions, alerts };
  }

  private async priceFor(symbol: string, position: PositionRow): Promise<{ price: number; basis: PriceBasis; closed15m?: { closeTime: number; close: number } | null }> {
    if (this.deps.price) {
      try {
        const snapshot = await this.deps.price(symbol);
        if (snapshot && Number.isFinite(snapshot.last) && snapshot.last > 0) {
          return { price: snapshot.last, basis: 'last', closed15m: snapshot.closed15m ?? null };
        }
      } catch (error) {
        logger.warn('monitor_price_failed', { symbol, error });
      }
    }
    // No last/closed bar: keep the position protected but never pretend mark is a decision price.
    const mark = Number(position.markPrice);
    return { price: Number.isFinite(mark) && mark > 0 ? mark : 0, basis: 'mark', closed15m: null };
  }

  /** TP1 confirmed by the exchange: the only state that may lock BE and trail. */
  private async markTp1Filled(stored: StoredPlan): Promise<void> {
    this.tp1Filled.add(stored.id);
    if (stored.tp1Filled) return;
    stored.tp1Filled = true;
    await this.deps.plans.persistNow(stored).catch(() => { /* probe retries next tick */ });
  }

  /** Quantity actually filled at/through TP1 — a printed level is not a fill. */
  private async tp1FillQty(stored: StoredPlan): Promise<number> {
    if (typeof this.deps.client.getUserTrades !== 'function') return 0;
    const plan = stored.plan;
    const openedAt = stored.enteredAt ?? stored.createdAt;
    const closeSide = plan.side === 1 ? 'SELL' : 'BUY';
    try {
      const trades = await this.deps.client.getUserTrades(plan.symbol, {
        startTime: Math.max(0, openedAt - 60_000),
        limit: 500
      });
      return trades
        .filter((trade) => trade.side === closeSide && Number(trade.qty) > 0 && Number(trade.time) >= openedAt - 1_000)
        .filter((trade) => plan.side === 1 ? Number(trade.price) >= plan.tp1 : Number(trade.price) <= plan.tp1)
        .reduce((sum, trade) => sum + Number(trade.qty), 0);
    } catch {
      return 0;
    }
  }

  /**
   * Move the protective stop. The trigger must be on the symbol's price grid
   * and on the safe side of the last price: sending a raw float (e.g. 56.898
   * for SOL, tick 0.01) makes Binance reject it with -1111 and, worse, the
   * cancel-then-place sequence leaves the position unprotected on every retry.
   */
  private async moveSl(stored: StoredPlan, planAlgos: AlgoRow[], newSl: number, price = 0): Promise<boolean> {
    const symbol = stored.plan.symbol;
    // A failed move waits before touching protection again; retrying every
    // 15s cannot fix a deterministic error and adds unprotected windows.
    if (this.now() < (this.slRetryAt.get(stored.id) ?? 0)) return false;
    if (!this.deps.tickSize) return false; // monitoring without exchange filters: never guess a price
    const tick = await this.deps.tickSize(symbol).catch(() => null);
    if (!tick || !(tick > 0)) {
      await this.deps.alerts.raise({
        severity: 'warn',
        kind: 'SL_MOVE_NO_FILTERS',
        symbol,
        message: `không đọc được tickSize ${symbol}; giữ SL cũ thay vì gửi giá sai precision`,
        payload: { planId: stored.id, attempted: newSl }
      });
      this.slRetryAt.set(stored.id, this.now() + 15 * 60_000);
      return false;
    }
    const target = roundPrice(newSl, tick);
    const closeSide: 'BUY' | 'SELL' = stored.plan.side === 1 ? 'SELL' : 'BUY';
    const oldAlgo = planAlgos.find((algo) => roleOfAlgo(stored.id, stored.plan, algo) === 'sl');
    const parsedOld = Number(oldAlgo?.triggerPrice);
    const oldSl = parsedOld > 0 ? parsedOld : (stored.managedSl ?? stored.plan.sl);
    const nextId = nextSlAlgoId(stored.id, oldAlgo?.clientAlgoId);

    // A stop on the wrong side of the market would fire instantly at market.
    // Without a trustworthy last price we cannot prove the side, so keep the old stop.
    if (!(price > 0)) return false;
    if (stored.plan.side === 1 ? target >= price : target <= price) {
      this.slRetryAt.set(stored.id, this.now() + 5 * 60_000);
      await this.deps.alerts.raise({
        severity: 'warn',
        kind: 'SL_MOVE_SKIPPED',
        symbol,
        message: `bỏ dời SL ${symbol} ${oldSl} → ${target}: đã ở phía kích hoạt (last ${price})`,
        payload: { planId: stored.id, from: oldSl, to: target, price }
      });
      return false;
    }
    // Rounding can collapse the improvement (or the price is already there).
    if (oldSl > 0 && Math.abs(target - oldSl) < tick / 2) return false;

    if (oldAlgo) {
      try { await this.deps.client.cancelAlgo(symbol, oldAlgo.algoId); } catch { /* ignore */ }
    }
    let placed: AlgoRow | null = null;
    let accepted = target;
    try {
      // A stop that does not sit on the exchange grid is rejected with -1111 /
      // "Precision is over the maximum" (SOL 2026-12-11: 21 failed BE moves).
      // Retry on a coarser grid, rounding away from the market so the stop
      // never becomes tighter than the level we asked for.
      for (let attempt = 0; attempt < 3 && !placed; attempt++) {
        const price = attempt === 0 ? target : coarsen(newSl, tick * 10 ** attempt, stored.plan.side);
        try {
          placed = await this.deps.client.placeAlgoOrder({
            symbol,
            side: closeSide,
            type: 'STOP_MARKET',
            triggerPrice: price,
            closePosition: true,
            clientAlgoId: nextId
          });
          accepted = price;
        } catch (error) {
          if (attempt === 2 || !isPrecisionError(error)) throw error;
          await this.deps.alerts.raise({
            severity: 'warn', kind: 'SL_PRECISION_RETRY', symbol,
            message: `SL ${symbol} ${price} bị lỗi precision, thử lại với bước ${tick * 10 ** (attempt + 1)}`,
            payload: { planId: stored.id, price, tick: tick * 10 ** attempt, error: error instanceof Error ? error.message : 'unknown' }
          });
        }
      }
      if (!placed) throw new Error('SL place returned no algo');
      const open = await this.deps.client.getOpenAlgos(symbol);
      const verified = open.some((algo) => algo.clientAlgoId === nextId);
      if (!verified) throw new Error('SL verify failed');
      stored.managedSl = accepted;
      this.slRetryAt.delete(stored.id);
      // Persist immediately: after a restart the trail must not be forgotten
      // (it also decides whether a close is labelled SL or TRAIL_SL).
      await this.deps.plans.persistNow(stored).catch(() => { /* next move retries */ });
      // Keep the caller's snapshot current: a trail move later in the same tick
      // must see the new algo, not the one we just cancelled.
      const nextAlgo: AlgoRow = { ...placed, clientAlgoId: placed.clientAlgoId ?? nextId };
      const index = planAlgos.findIndex((algo) => algo.algoId === oldAlgo?.algoId);
      if (index >= 0) planAlgos[index] = nextAlgo;
      else planAlgos.push(nextAlgo);
      void this.deps.journal?.append('sl_moved', {
        from: oldSl,
        to: accepted,
        requested: newSl,
        tickSize: tick,
        clientAlgoId: placed.clientAlgoId ?? nextId,
        priceBasis: 'last'
      }, stored.id);
      await this.deps.alerts.raise({
        severity: 'info', kind: 'SL_MOVED', symbol,
        message: `dời SL ${symbol} ${oldSl} → ${accepted}`,
        payload: { planId: stored.id, from: oldSl, to: accepted }
      });
      return true;
    } catch (error) {
      // A placed-but-unverified new stop must not survive next to the restored
      // one — two SL algos on the same position can close it twice.
      if (placed?.algoId) {
        try { await this.deps.client.cancelAlgo(symbol, placed.algoId); } catch { /* alert below */ }
      }
      // Never leave the position unprotected: restore the old stop.
      let restored = false;
      try {
        await this.deps.client.placeAlgoOrder({
          symbol,
          side: closeSide,
          type: 'STOP_MARKET',
          triggerPrice: roundPrice(oldSl, tick),
          closePosition: true,
          clientAlgoId: `${stored.id}-sl`.slice(0, 32)
        });
        restored = true;
      } catch { /* alert below */ }
      this.slRetryAt.set(stored.id, this.now() + 5 * 60_000);
      await this.deps.alerts.raise({
        severity: 'critical', kind: 'SL_MOVE_FAILED', symbol,
        message: `dời SL ${symbol} thất bại; ${restored ? `đã khôi phục SL ${oldSl}` : 'CHƯA khôi phục được SL'}`,
        payload: { planId: stored.id, from: oldSl, to: target, requested: newSl, error: error instanceof Error ? error.message : 'unknown' }
      });
      if (!restored) {
        await this.deps.alerts.raise({
          severity: 'critical', kind: 'SL_RESTORE_FAILED', symbol,
          message: `KHÔNG đặt lại được SL ${oldSl} cho ${symbol} — vị thế đang không được bảo vệ`,
          payload: { planId: stored.id, oldSl }
        });
      }
      return false;
    }
  }

  private async closePartial(
    stored: StoredPlan,
    position: PositionRow,
    price: number,
    basis: PriceBasis
  ): Promise<boolean> {
    const amount = Number(position.positionAmt);
    if (!(Math.abs(amount) > 0)) return false;
    const half = amount / 2;
    try {
      await this.deps.client.closePartial(stored.plan.symbol, half);
    } catch {
      await this.deps.alerts.raise({
        severity: 'critical', kind: 'CLOSE_FAILED', symbol: stored.plan.symbol,
        message: `đóng 50% ${stored.plan.symbol} THẤT BẠI - giữ nguyên SL/TP`,
        payload: { planId: stored.id, amount: half }
      });
      return false;
    }
    void this.deps.journal?.append('partial_checkpoint', {
      symbol: stored.plan.symbol,
      amount: half,
      r: rFromPrice(stored.plan, price),
      priceBasis: basis,
      action: 'HALF'
    }, stored.id);
    await this.deps.alerts.raise({
      severity: 'info', kind: 'PARTIAL', symbol: stored.plan.symbol,
      message: `chốt 50% ${stored.plan.symbol} (${stored.id})`,
      payload: { planId: stored.id, amount: half, r: rFromPrice(stored.plan, price), priceBasis: basis }
    });
    return true;
  }

  private async closePlan(
    stored: StoredPlan,
    position: PositionRow,
    planAlgos: AlgoRow[],
    reason: string,
    price: number,
    basis: PriceBasis,
    rAtDecision: number,
    extra?: { checkpoint?: Record<string, unknown> }
  ): Promise<void> {
    const amount = Number(position.positionAmt);
    let closed = false;
    try {
      await this.deps.client.closePosition(stored.plan.symbol, amount);
      closed = true;
    } catch { /* keep SL/TP if the close failed */ }
    if (!closed) {
      await this.deps.alerts.raise({
        severity: 'critical', kind: 'CLOSE_FAILED', symbol: stored.plan.symbol,
        message: `đóng ${stored.plan.symbol} (${reason}) THẤT BẠI - giữ nguyên SL/TP`,
        payload: { planId: stored.id, amount, reason }
      });
      return; // stay ENTERED_LIVE so the next tick retries; never strip protection
    }
    for (const algo of planAlgos) {
      try { await this.deps.client.cancelAlgo(stored.plan.symbol, algo.algoId); } catch { /* ignore */ }
    }
    // D-05: position=0 must leave no algo behind, including algos without clientAlgoId.
    try {
      const remaining = await this.deps.client.getOpenAlgos(stored.plan.symbol);
      for (const algo of remaining) {
        try { await this.deps.client.cancelAlgo(stored.plan.symbol, algo.algoId); } catch { /* ignore */ }
      }
    } catch { /* best effort; next tick's orphan sweep will retry */ }
    await this.deps.plans.cancel(stored.id, reason).catch((error: unknown) => {
      logger.warn('plan_cancel_persist_failed', { planId: stored.id, error });
    });
    stored.status = 'CANCELLED';
    stored.result = reason;
    await recordTradeClosed({
      journal: this.deps.journal,
      client: this.deps.client,
      stored,
      reason,
      closedAt: this.now(),
      source: 'monitor',
      exitPrice: price,
      priceBasis: basis,
      rAtDecision,
      tp1Hit: this.tp1Filled.has(stored.id) || Boolean(stored.tp1Filled),
      checkpoint: extra?.checkpoint
    }).catch((error: unknown) => logger.warn('trade_record_failed', { planId: stored.id, error }));
    this.tp1Filled.delete(stored.id);
    this.tp1ProbeAt.delete(stored.id);
    this.missingTicks.delete(stored.id);
    this.sltpHealthy.delete(stored.id);
    this.structureDeferred.delete(stored.id);
    await this.deps.alerts.ack?.('SLTP_MISSING', stored.plan.symbol);
    await this.deps.alerts.raise({
      severity: 'warn',
      kind: reason,
      symbol: stored.plan.symbol,
      message: `đóng ${stored.plan.symbol} (${reason})`,
      payload: { planId: stored.id, amount, priceBasis: basis }
    });
  }
}
