import type { Pool } from 'mysql2/promise';
import { pool } from './db.js';
import { config } from './config.js';
import { logger } from './util/logger.js';

export type AlertSeverity = 'info' | 'warn' | 'critical';

export interface AlertInput {
  severity: AlertSeverity;
  kind: string;
  symbol?: string;
  message: string;
  payload?: Record<string, unknown>;
}

export interface Alert extends AlertInput {
  id: string;
  ts: number;
}

const randomId = (): string => `alt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

export class AlertBus {
  private readonly listeners = new Set<(alert: Alert) => void>();
  private readonly recent = new Map<string, number>();
  private readonly history: Alert[] = [];

  constructor(
    private readonly now: () => number = Date.now,
    private readonly dedupeMs = 5 * 60_000,
    private readonly db: Pool = pool
  ) {}

  subscribe(listener: (alert: Alert) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** F-02: small in-memory ring for the SSE snapshot; no DB query on every tick. */
  recentAlerts(limit = 20): Alert[] {
    return this.history.slice(-Math.max(1, limit));
  }

  async raise(input: AlertInput): Promise<Alert> {
    const key = `${input.kind}:${input.symbol ?? ''}`;
    const last = this.recent.get(key);
    if (last !== undefined && this.now() - last < this.dedupeMs) {
      return { ...input, id: 'deduped', ts: this.now() };
    }
    this.recent.set(key, this.now());
    const alert: Alert = { ...input, id: randomId(), ts: this.now() };
    this.history.push(alert);
    if (this.history.length > 100) this.history.splice(0, this.history.length - 100);
    logger.warn('alert', { ...alert });
    for (const listener of this.listeners) listener(alert);
    try {
      await this.db.execute(
        'INSERT INTO alerts (env, ts, severity, kind, symbol, message, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [config.execEnv, alert.ts, alert.severity, alert.kind, alert.symbol ?? null, alert.message, JSON.stringify(alert.payload ?? {})]
      );
    } catch (error) {
      logger.warn('alert_db_failed', { kind: alert.kind, error });
    }
    return alert;
  }

  /** Ack stale alerts for symbols that no longer have a live plan. */
  async ackClosedSymbols(symbols: string[]): Promise<number> {
    try {
      const params: Array<string | number> = [this.now()];
      let where = 'ack_at IS NULL AND symbol IS NOT NULL';
      if (symbols.length > 0) {
        where += ` AND symbol NOT IN (${symbols.map(() => '?').join(',')})`;
        params.push(...symbols);
      }
      const [result] = await this.db.execute(`UPDATE alerts SET ack_at = ? WHERE ${where}`, params);
      return Number((result as { affectedRows?: number }).affectedRows ?? 0);
    } catch (error) {
      logger.warn('alert_ack_stale_failed', { error });
      return 0;
    }
  }

  /** Ack alerts older than a cutoff; old warnings must not pile up in the UI. */
  async ackOlderThan(cutoff: number): Promise<number> {
    try {
      const [result] = await this.db.execute(
        'UPDATE alerts SET ack_at = ? WHERE ack_at IS NULL AND ts < ?',
        [this.now(), cutoff]
      );
      return Number((result as { affectedRows?: number }).affectedRows ?? 0);
    } catch (error) {
      logger.warn('alert_ack_old_failed', { error });
      return 0;
    }
  }

  /** Ack open alerts of a kind (optionally one symbol); used to clear stale SLTP warnings. */
  async ack(kind: string, symbol?: string): Promise<number> {
    try {
      const params: Array<string | number> = symbol ? [this.now(), kind, symbol] : [this.now(), kind];
      const [result] = await this.db.execute(
        `UPDATE alerts SET ack_at = ? WHERE ack_at IS NULL AND kind = ?${symbol ? ' AND symbol = ?' : ''}`,
        params
      );
      return Number((result as { affectedRows?: number }).affectedRows ?? 0);
    } catch (error) {
      logger.warn('alert_ack_failed', { kind, symbol, error });
      return 0;
    }
  }
}
