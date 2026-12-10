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
    return [...this.plans.values()];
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

  /** A-04: capture R exactly once at the first tick at/after the 3h checkpoint. */
  recordRAt3h(id: string, value: number): void {
    const stored = this.plans.get(id);
    if (!stored || stored.rAt3h !== null || !Number.isFinite(value)) return;
    stored.rAt3h = value;
    if (this.persist) void this.save(stored);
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
