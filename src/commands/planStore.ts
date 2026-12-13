import { randomUUID } from 'node:crypto';
import type { TradePlan } from '../rules/plan.js';
import { pool } from '../db.js';
import { config } from '../config.js';
import { logger } from '../util/logger.js';

export type PlanStatus = 'NEW' | 'ENTERED_PAPER' | 'ENTERED_LIVE' | 'EXPIRED' | 'CANCELLED';

export interface StoredPlan {
  id: string;
  plan: TradePlan;
  createdAt: number;
  expiresAt: number;
  status: PlanStatus;
  approved: boolean;
  aiVerdict?: string;
  enteredAt?: number;
  entryPrice?: number;
  result?: string;
  /** A-04: R measured once at the first tick after 3h; never overwritten. */
  rAt3h: number | null;
  /** D-02: current SL after BE/trail; plan.sl remains the original risk SL. */
  managedSl?: number;
  beMoved?: boolean;
  /** D-02: TP1 must be an exchange fill before BE/trail may arm. */
  tp1Filled?: boolean;
  partialAtCheckpoint?: boolean;
  /** D-03: one controlled extension only. */
  extendedFrom?: number;
  extendedTo?: number;
  extendedAt?: number;
}

export interface EnterResult {
  ok: boolean;
  code?: string;
  already?: boolean;
  stored?: StoredPlan;
}

export class PlanStore {
  private readonly plans = new Map<string, StoredPlan>();

  constructor(
    private readonly persist = true,
    private readonly now: () => number = Date.now
  ) {}

  create(plan: TradePlan, ttlMs = 5 * 60_000, approved = false): StoredPlan {
    const now = this.now();
    const stored: StoredPlan = {
      id: `pln_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      plan,
      createdAt: now,
      expiresAt: Math.min(now + ttlMs, plan.expiresAt || now + ttlMs),
      status: 'NEW',
      approved,
      rAt3h: null
    };
    this.plans.set(stored.id, stored);
    if (this.persist) void this.save(stored);
    return stored;
  }

  get(id: string): StoredPlan | null {
    return this.plans.get(id) ?? null;
  }

  list(): StoredPlan[] {
    // A NEW plan past its TTL can never be entered. Expire it on read so the
    // Positions page does not keep showing a dead "waiting" plan after a
    // candidate was evaluated but not used.
    const now = this.now();
    const active: StoredPlan[] = [];
    for (const stored of this.plans.values()) {
      if (stored.status === 'NEW' && Number(stored.expiresAt) < now) {
        stored.status = 'EXPIRED';
        stored.result = 'TTL_EXPIRED';
        if (this.persist) void this.save(stored);
        continue;
      }
      active.push(stored);
    }
    return active;
  }

  /** Idempotent enter: repeated calls return the first result, never a duplicate order. */
  enter(id: string, currentPrice: number, mode: 'paper' | 'live' = 'paper'): EnterResult {
    const stored = this.plans.get(id);
    if (!stored) return { ok: false, code: 'PLAN_NOT_FOUND' };
    if (!stored.approved) return { ok: false, code: 'PLAN_NOT_APPROVED', stored };
    if (stored.status === 'CANCELLED' || stored.status === 'EXPIRED') {
      return { ok: false, code: `PLAN_${stored.status}`, stored };
    }
    if (stored.status === 'ENTERED_PAPER' || stored.status === 'ENTERED_LIVE') {
      return { ok: true, already: true, stored };
    }
    if (this.now() > stored.expiresAt) {
      stored.status = 'EXPIRED';
      return { ok: false, code: 'PLAN_EXPIRED', stored };
    }
    const drift = Math.abs(currentPrice - stored.plan.entry) / stored.plan.entry;
    if (!Number.isFinite(currentPrice) || drift > 0.003) {
      return { ok: false, code: 'PLAN_DRIFT', stored };
    }
    stored.status = mode === 'live' ? 'ENTERED_LIVE' : 'ENTERED_PAPER';
    stored.enteredAt = this.now();
    stored.entryPrice = currentPrice;
    stored.result = mode === 'live' ? 'LIVE' : 'PAPER';
    if (this.persist) void this.save(stored);
    return { ok: true, stored };
  }

  /** Mark a plan live after the exchange fill; drift is already reflected in the fill price. */
  markLive(id: string, fillPrice: number, result = 'LIVE'): EnterResult {
    const stored = this.plans.get(id);
    if (!stored) return { ok: false, code: 'PLAN_NOT_FOUND' };
    if (stored.status === 'ENTERED_LIVE') return { ok: true, already: true, stored };
    if (!stored.approved) return { ok: false, code: 'PLAN_NOT_APPROVED', stored };
    stored.status = 'ENTERED_LIVE';
    stored.enteredAt = this.now();
    stored.entryPrice = fillPrice;
    stored.result = result;
    if (this.persist) void this.save(stored);
    return { ok: true, stored };
  }

  /**
   * The exchange position is gone (manual close, SL/TP fill): close the plan so
   * it stops consuming the risk budget and stops looking like an open position.
   */
  async cancel(id: string, reason: string): Promise<boolean> {
    const stored = this.plans.get(id);
    if (!stored) return false;
    if (stored.status === 'CANCELLED' || stored.status === 'EXPIRED') return false;
    stored.status = 'CANCELLED';
    stored.result = reason;
    // Await the write: a stale ENTERED_LIVE row would make the next restart
    // reconcile the same close and write a duplicate trade record.
    if (this.persist) await this.save(stored);
    return true;
  }

  /** A-04: capture R exactly once at the first tick at/after the 3h checkpoint. */
  recordRAt3h(id: string, value: number): void {
    const stored = this.plans.get(id);
    if (!stored || stored.rAt3h !== null || !Number.isFinite(value)) return;
    stored.rAt3h = value;
    if (this.persist) void this.save(stored);
  }

  /**
   * Persist an in-place mutation (SL moved to BE/trail, TP1 confirmed filled) now.
   * Without this the trailed SL and its `managedSl` died with the process, so a
   * restart reported the stop as missing and mislabelled the close as external.
   */
  async persistNow(stored: StoredPlan): Promise<void> {
    if (!this.persist) return;
    await this.save(stored);
  }

  /**
   * Restore open plans after a restart. Without this the exchange keeps the
   * position and its SL/TP while the monitor has no plan to manage: it reports
   * the position as orphaned and never applies time-stop/checkpoint rules.
   */
  async hydrate(): Promise<number> {
    if (!this.persist) return 0;
    try {
      const [rows] = await pool.execute(
        `SELECT payload FROM plans WHERE env = ? AND status IN ('NEW','ENTERED_PAPER','ENTERED_LIVE')`,
        [config.execEnv]
      );
      const records = rows as Array<{ payload?: unknown }>;
      let loaded = 0;
      for (const record of records) {
        let raw = record.payload;
        if (typeof raw === 'string') {
          try { raw = JSON.parse(raw); } catch { continue; }
        }
        const stored = raw as StoredPlan | null;
        if (!stored?.id || !stored.plan?.symbol) continue;
        if (this.plans.has(stored.id)) continue;
        // A NEW plan that already passed its TTL can never be entered; keep it
        // out of the active list so the UI does not show dead plans.
        if (stored.status === 'NEW' && Number(stored.expiresAt) < this.now()) {
          stored.status = 'EXPIRED';
          if (this.persist) void this.save(stored);
          continue;
        }
        this.plans.set(stored.id, {
          ...stored,
          rAt3h: stored.rAt3h ?? null,
          plan: { ...stored.plan, tier: stored.plan.tier ?? 'FULL' }
        });
        loaded += 1;
      }
      if (loaded > 0) logger.info('plans_hydrated', { count: loaded });
      return loaded;
    } catch (error) {
      logger.warn('plans_hydrate_failed', { error });
      return 0;
    }
  }

  private async save(stored: StoredPlan): Promise<void> {
    try {
      await pool.execute(
        `INSERT INTO plans (id, env, symbol, side, horizon, entry, sl, tp1, tp2, qty, risk_pct, fee_r, status, created_at, expires_at, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE status=VALUES(status), payload=VALUES(payload)`,
        [
          stored.id, config.execEnv, stored.plan.symbol,
          stored.plan.side === 1 ? 'LONG' : 'SHORT', stored.plan.bucket,
          stored.plan.entry, stored.plan.sl, stored.plan.tp1, stored.plan.tp2,
          stored.plan.qty, stored.plan.riskPct, stored.plan.feeR,
          stored.status, stored.createdAt, stored.expiresAt, JSON.stringify(stored)
        ]
      );
    } catch (error) {
      logger.warn('plan_store_save_failed', { id: stored.id, error });
    }
  }
}
