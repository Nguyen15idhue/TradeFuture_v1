import type { BinanceClient } from '../binance.js';
import type { EnvName } from '../config.js';
import { closedBars, parseKline, TF_MS, type Bar, type Interval } from '../collectors/klines.js';
import { loadCandles, saveCandles } from './candles.js';
import { logger } from '../util/logger.js';

export interface CandleProvider {
  history(symbol: string, interval: Interval, limit: number): Promise<Bar[]>;
}

export interface CandleStore {
  load(env: EnvName, symbol: string, interval: Interval, limit: number): Promise<Bar[]>;
  save(env: EnvName, symbol: string, interval: Interval, bars: Bar[]): Promise<number>;
}

export interface CandleServiceOptions {
  client: BinanceClient;
  env: EnvName;
  now?: () => number;
  store?: CandleStore;
  /** Minimum bars needed before a scan can compute EMA50(4h). */
  minBars?: number;
  /** Do not retry a failed/short backfill more often than this. */
  retryMs?: number;
}

const dbStore: CandleStore = {
  load: (env, symbol, interval, limit) => loadCandles(env, symbol, interval, limit),
  save: (env, symbol, interval, bars) => saveCandles(env, symbol, interval, bars)
};

/**
 * Long-term fix for kline request volume: candles live in MySQL and are only
 * refreshed when a new bar has closed. A 477-symbol scan becomes 477 DB reads
 * instead of 477 × 240 bars downloaded every few minutes; on the hour it costs
 * one small request per symbol (limit ≤100 → weight 1).
 */
export class CandleService implements CandleProvider {
  private readonly inflight = new Map<string, Promise<Bar[]>>();
  private readonly backfillAttemptAt = new Map<string, number>();
  private readonly now: () => number;
  private readonly store: CandleStore;
  private readonly minBars: number;
  private readonly retryMs: number;

  constructor(private readonly options: CandleServiceOptions) {
    this.now = options.now ?? Date.now;
    this.store = options.store ?? dbStore;
    this.minBars = Math.max(20, options.minBars ?? 200);
    this.retryMs = Math.max(60_000, options.retryMs ?? 15 * 60_000);
  }

  history(symbol: string, interval: Interval, limit: number): Promise<Bar[]> {
    const key = `${symbol}:${interval}:${limit}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const task = this.load(symbol, interval, limit).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async load(symbol: string, interval: Interval, limit: number): Promise<Bar[]> {
    const now = this.now();
    const barMs = TF_MS[interval];
    let stored: Bar[] = [];
    try {
      stored = await this.store.load(this.options.env, symbol, interval, limit);
    } catch (error) {
      logger.warn('candles_load_failed', { symbol, interval, error: error instanceof Error ? error.message : String(error) });
    }

    const last = stored.at(-1);
    const needed = Math.min(limit, this.minBars);
    const expectedLastOpen = Math.floor(now / barMs) * barMs - barMs;
    const enoughHistory = stored.length >= needed;
    const upToDate = last !== undefined && last.t >= expectedLastOpen;
    if (enoughHistory && upToDate) return stored.slice(-limit);

    // A short history (new listing) is retried only occasionally, not on every scan.
    const attemptKey = `${symbol}:${interval}`;
    const lastAttempt = this.backfillAttemptAt.get(attemptKey) ?? 0;
    if (!enoughHistory && now - lastAttempt < this.retryMs) return stored;
    this.backfillAttemptAt.set(attemptKey, now);

    // Tail refresh: ask only for the bars that can have closed since the last
    // stored one. limit=2 costs weight 1 instead of re-reading 240 bars (weight 2).
    const tail = enoughHistory && last !== undefined;
    const startTime = tail
      ? last.t
      : now - limit * barMs;
    const requestLimit = tail
      ? Math.min(1_000, Math.max(2, Math.ceil((expectedLastOpen - last.t) / barMs) + 2))
      : Math.max(2, Math.min(1_500, limit));
    let fetched: Bar[] = [];
    try {
      const rows = await this.options.client.getKlines(symbol, interval, {
        startTime,
        endTime: now,
        limit: requestLimit,
        priority: 'low'
      });
      fetched = rows.map(parseKline);
    } catch (error) {
      if (enoughHistory) {
        logger.warn('candles_refresh_failed_using_cache', {
          symbol,
          interval,
          bars: stored.length,
          error: error instanceof Error ? error.message : String(error)
        });
        return stored;
      }
      throw error;
    }

    const closed = closedBars(fetched, now);
    if (closed.length > 0) {
      try {
        await this.store.save(this.options.env, symbol, interval, closed);
      } catch (error) {
        logger.warn('candles_save_failed', { symbol, interval, error: error instanceof Error ? error.message : String(error) });
      }
    }

    const merged = new Map<number, Bar>(stored.map((bar) => [bar.t, bar]));
    for (const bar of closed) merged.set(bar.t, bar);
    return [...merged.values()].sort((a, b) => a.t - b.t).slice(-limit);
  }
}
