import type { PrivateClient, PositionRow, AlgoRow } from '../exchange/private.js';
import type { PlanStore, StoredPlan } from '../commands/planStore.js';
import type { AlertBus } from '../alerts.js';
import type { KillSwitch } from './killSwitch.js';
import type { Journal } from '../journal.js';
import { logger } from '../util/logger.js';

export interface MonitorDeps {
  client: PrivateClient;
  plans: PlanStore;
  alerts: AlertBus;
  killSwitch: KillSwitch;
  now?: () => number;
  intervalMs?: number;
  checkpointMs?: number;
  journal?: Journal;
}

export interface MonitorTickResult {
  skipped: boolean;
  checked: number;
  actions: string[];
  alerts: number;
}

export class Monitor {
  private timer: NodeJS.Timeout | null = null;
  private lastTickAt = 0;
  private readonly tp1Hits = new Set<string>();
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly checkpointMs: number;

  constructor(private readonly deps: MonitorDeps) {
    this.now = deps.now ?? Date.now;
    this.intervalMs = deps.intervalMs ?? 15_000;
    this.checkpointMs = deps.checkpointMs ?? 3 * 3_600_000;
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

  async tick(): Promise<MonitorTickResult> {
    if (this.deps.killSwitch.status().enabled) {
      return { skipped: true, checked: 0, actions: [], alerts: 0 };
    }
    this.lastTickAt = this.now();
    const [positions, algos] = await Promise.all([
      this.deps.client.getPositions(),
      this.deps.client.getOpenAlgos()
    ]);
    const actions: string[] = [];
    let alerts = 0;

    const livePlans = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_LIVE');
    for (const stored of livePlans) {
      const position = positions.find((row) => row.symbol === stored.plan.symbol);
      if (!position) {
        await this.deps.alerts.raise({ severity: 'warn', kind: 'POSITION_MISSING', symbol: stored.plan.symbol, message: 'vị thế biến mất', payload: { planId: stored.id } });
        alerts++;
        continue;
      }
      const symbolAlgos = algos.filter((algo) => algo.symbol === stored.plan.symbol);
      const expectedIds = ['sl', 'tp1', 'tp2'].map((suffix) => `${stored.id}-${suffix}`.slice(0, 32));
      const identified = symbolAlgos.filter((algo) => algo.clientAlgoId && expectedIds.includes(algo.clientAlgoId));
      // Older API/mocks may not expose clientAlgoId — fall back to symbol count.
      const planAlgos = identified.length > 0 ? identified : symbolAlgos;
      if (planAlgos.length < 3) {
        await this.deps.alerts.raise({ severity: 'critical', kind: 'SLTP_MISSING', symbol: stored.plan.symbol, message: `chỉ còn ${planAlgos.length}/3 algo`, payload: { planId: stored.id } });
        alerts++;
      }

      // TP1 may have filled between ticks: mark reached TP1 or its algo vanished.
      const mark = Number(position.markPrice);
      const markHit = stored.plan.side === 1 ? mark >= stored.plan.tp1 : mark <= stored.plan.tp1;
      const hasAlgoIds = planAlgos.some((algo) => Boolean(algo.clientAlgoId));
      const tp1Id = `${stored.id}-tp1`.slice(0, 32);
      const tp1Gone = hasAlgoIds && !planAlgos.some((algo) => algo.clientAlgoId === tp1Id);
      if (markHit || tp1Gone) this.tp1Hits.add(stored.id);

      const now = this.now();
      if (now >= stored.plan.timeStop) {
        await this.closePlan(stored, position, planAlgos, 'TIME_STOP');
        actions.push(`TIME_STOP ${stored.plan.symbol}`);
        alerts++;
        continue;
      }

      const enteredAt = stored.enteredAt ?? stored.createdAt;
      const r = this.rMultiple(stored, position);
      if (now - enteredAt >= this.checkpointMs && r < 0) {
        await this.closePlan(stored, position, planAlgos, 'CHECKPOINT_3H');
        actions.push(`CHECKPOINT_3H ${stored.plan.symbol} R=${r.toFixed(2)}`);
        alerts++;
      }
    }

    const positionSymbols = new Set(positions.map((row) => row.symbol));
    const orphanSymbols = new Set(algos.filter((algo) => !positionSymbols.has(algo.symbol)).map((algo) => algo.symbol));
    for (const symbol of orphanSymbols) {
      const list = algos.filter((algo) => algo.symbol === symbol);
      for (const algo of list) {
        try { await this.deps.client.cancelAlgo(symbol, algo.algoId); } catch { /* ignore */ }
      }
      await this.deps.alerts.raise({ severity: 'warn', kind: 'ORPHAN_ALGO', symbol, message: `cancel ${list.length} algo mồ côi`, payload: { count: list.length } });
      actions.push(`ORPHAN_ALGO ${symbol}`);
      alerts++;
    }

    for (const position of positions) {
      const managed = livePlans.some((plan) => plan.plan.symbol === position.symbol);
      if (!managed) {
        await this.deps.alerts.raise({ severity: 'info', kind: 'ORPHAN_POSITION', symbol: position.symbol, message: 'vị thế không do hệ thống mở', payload: { amt: position.positionAmt } });
        alerts++;
      }
    }

    return { skipped: false, checked: positions.length, actions, alerts };
  }

  private rMultiple(stored: StoredPlan, position: PositionRow): number {
    const entry = stored.plan.entry;
    const stop = stored.plan.sl;
    const mark = Number(position.markPrice);
    const distance = Math.abs(entry - stop);
    if (!(distance > 0) || !(mark > 0)) return 0;
    return stored.plan.side === 1 ? (mark - entry) / distance : (entry - mark) / distance;
  }

  private async closePlan(stored: StoredPlan, position: PositionRow, planAlgos: AlgoRow[], reason: string): Promise<void> {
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
    stored.status = 'CANCELLED';
    stored.result = reason;
    const entry = stored.plan.entry;
    const exit = Number(position.markPrice);
    const slip = stored.entryPrice && entry > 0
      ? (stored.plan.side === 1 ? (stored.entryPrice / entry - 1) : (entry / stored.entryPrice - 1)) * 100
      : 0;
    void this.deps.journal?.append('trade_closed', {
      ts: this.now(),
      symbol: stored.plan.symbol,
      class: stored.plan.assetClass ?? 'crypto',
      playbook: stored.plan.ruleset.join('+'),
      horizon: stored.plan.bucket,
      r: this.rMultiple(stored, position),
      tp1Hit: this.tp1Hits.has(stored.id),
      reason,
      slippagePct: slip,
      entry,
      exit,
      atrPct: stored.plan.atrPct ?? 0
    }, stored.id);
    this.tp1Hits.delete(stored.id);
    await this.deps.alerts.raise({
      severity: 'warn',
      kind: reason,
      symbol: stored.plan.symbol,
      message: `đóng ${stored.plan.symbol} (${reason})`,
      payload: { planId: stored.id, amount }
    });
  }
}
