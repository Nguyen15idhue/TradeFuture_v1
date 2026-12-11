import type { BinanceClient } from '../binance.js';
import { aggregate, closedBars, parseKline, type Bar } from '../collectors/klines.js';
import { atr, ema, last } from '../features/indicators.js';
import { swingHighLow } from '../features/structure.js';
import { RULES, bucketFor, reachFor, type Side } from '../rules/config.js';
import type { UniverseEntry } from '../universe.js';
import type { CandleProvider } from '../store/candleService.js';

export interface ScanRow {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'NONE';
  pass: number;
  fails: string[];
  /** H-05: horizon used for reach/rr; the UI must show it. */
  hours: number;
  gates: string[];
  trend4: number;
  trend1: number;
  flow3: number | null;
  stopPct: number | null;
  atrPct: number | null;
  price: number;
  class: 'crypto' | 'tradfi';
  feeR: number | null;
  qv24h: number;
  changePct: number;
}

/** One completed chunk of the scan, pushed to the UI over SSE. */
export interface ScanProgressUpdate {
  /** Symbols attempted so far (includes failures and skipped symbols). */
  scanned: number;
  total: number;
  failed: number;
  /** Rows produced by this chunk only. */
  batch: ScanRow[];
  /** First error of this chunk, so a ban/outage is visible instead of silent. */
  error: string | null;
}

export interface ScanOptions {
  limit?: number;
  concurrency?: number;
  /** H-05: default 8h. */
  hours?: number;
  /** Minimum gap between outbound kline requests; 0 disables pacing. */
  requestGapMs?: number;
  /** Abort the scan after this many consecutive chunk failures (default 16). */
  maxConsecutiveFailures?: number;
  onProgress?: (update: ScanProgressUpdate) => void;
}

const GATE_IDS = ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr'] as const;

const dir = (price: number, fast: number | null, slow: number | null): number =>
  fast === null || slow === null ? 0 : price > fast && fast > slow ? 1 : price < fast && fast < slow ? -1 : 0;

const change = (bars: Bar[]): number => {
  const closes = bars.map((bar) => bar.c);
  const lastClose = closes[closes.length - 1];
  const previous = closes[closes.length - 2];
  return lastClose && previous ? (lastClose / previous - 1) * 100 : 0;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spread outbound requests instead of firing a full universe burst.
 * 558 symbols at 80ms apart is ~45s but stays well under Binance's
 * 2400 weight/min (klines limit≤500 costs weight 2 → 25 weight/s).
 */
const createPacer = (gapMs: number, now: () => number) => {
  let nextAt = 0;
  return async (): Promise<void> => {
    if (gapMs <= 0) return;
    const at = now();
    const wait = nextAt - at;
    nextAt = Math.max(at, nextAt) + gapMs;
    if (wait > 0) await sleep(wait);
  };
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class UniverseScanner {
  constructor(
    private readonly client: BinanceClient,
    private readonly now: () => number = Date.now,
    /** When present, candles come from the DB cache instead of Binance. */
    private readonly candles?: CandleProvider
  ) {}

  async scan(entries: UniverseEntry[], options: ScanOptions = {}): Promise<ScanRow[]> {
    const limit = Math.max(1, Math.min(entries.length, options.limit ?? 120));
    const concurrency = Math.max(1, Math.min(16, options.concurrency ?? 8));
    const hours = Number.isFinite(options.hours) && (options.hours ?? 0) > 0 ? options.hours! : 8;
    const now = this.now();
    const pace = createPacer(Math.max(0, options.requestGapMs ?? 0), this.now);
    const maxFailures = Math.max(4, options.maxConsecutiveFailures ?? 16);

    const [btcRows, ethRows] = await Promise.all([
      this.loadBars('BTCUSDT', pace, 12).catch(() => [] as Bar[]),
      this.loadBars('ETHUSDT', pace, 12).catch(() => [] as Bar[])
    ]);
    const btcChg = change(closedBars(btcRows, now));
    const ethChg = change(closedBars(ethRows, now));

    const selected = entries.slice(0, limit);
    const rows: ScanRow[] = [];
    let attempted = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    let firstError: string | null = null;

    for (let index = 0; index < selected.length; index += concurrency) {
      const chunk = selected.slice(index, index + concurrency);
      const settled = await Promise.allSettled(
        chunk.map((entry) => this.scanOne(entry, now, btcChg, ethChg, hours, pace))
      );

      const batch: ScanRow[] = [];
      let chunkFailures = 0;
      let chunkError: string | null = null;
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          if (result.value) batch.push(result.value);
        } else {
          chunkFailures += 1;
          failed += 1;
          chunkError ??= errorMessage(result.reason);
          firstError ??= chunkError;
        }
      }

      attempted += chunk.length;
      rows.push(...batch);
      consecutiveFailures = chunkFailures === chunk.length ? consecutiveFailures + chunkFailures : 0;

      options.onProgress?.({
        scanned: attempted,
        total: selected.length,
        failed,
        batch: batch.sort((a, b) => b.pass - a.pass || b.qv24h - a.qv24h),
        error: chunkError
      });

      // A 418 bans the whole IP; continuing the sweep both fails and extends
      // the ban. Stop on the first evidence instead of retrying 500 symbols.
      if (chunkError && /banned until|too many requests|status code 418|\b418\b/i.test(chunkError)) {
        throw new Error(`scan_aborted: ${chunkError}`);
      }
      if (consecutiveFailures >= maxFailures) {
        throw new Error(`scan_aborted: ${consecutiveFailures} lần lỗi liên tiếp — ${firstError ?? 'unknown'}`);
      }
    }
    return rows.sort((a, b) => b.pass - a.pass || b.qv24h - a.qv24h);
  }

  private async loadBars(symbol: string, pace: () => Promise<void>, limit: number): Promise<Bar[]> {
    if (this.candles) return this.candles.history(symbol, '1h', limit);
    await pace();
    const rows = await this.client.getKlines(symbol, '1h', { limit, priority: 'low' });
    return rows.map(parseKline);
  }

  private async scanOne(
    entry: UniverseEntry,
    now: number,
    btcChg: number,
    ethChg: number,
    hours: number,
    pace: () => Promise<void>
  ): Promise<ScanRow | null> {
    // 240 nến 1h → 60 nến 4h: đủ cho EMA50(4h); 120 nến chỉ cho 30 nến 4h nên EMA50 luôn null.
    const bars = closedBars(await this.loadBars(entry.symbol, pace, 240), now);
    if (bars.length < 60) return null;
    const h4 = aggregate(bars, 4 * 3_600_000);
    const price = bars[bars.length - 1]!.c;
    const e20_1 = last(ema(bars.map((bar) => bar.c), 20));
    const e50_1 = last(ema(bars.map((bar) => bar.c), 50));
    const e20_4 = last(ema(h4.map((bar) => bar.c), 20));
    const e50_4 = last(ema(h4.map((bar) => bar.c), 50));
    const atr1 = last(atr(bars, 14));
    const trend4 = dir(price, e20_4, e50_4);
    const trend1 = dir(price, e20_1, e50_1);
    const side = (trend4 !== 0 && trend4 === trend1 ? trend4 : 0) as Side | 0;

    const last3 = bars.slice(-3);
    const qv = last3.reduce((sum, bar) => sum + bar.qv, 0);
    const flow3 = qv > 0 ? last3.reduce((sum, bar) => sum + bar.takerBuyQuote, 0) / qv : null;
    const swing = swingHighLow(bars, 6);
    const stopPct = swing && atr1 && side !== 0
      ? (Math.abs((side === 1 ? swing.low - 0.3 * atr1 : swing.high + 0.3 * atr1) - price) / price) * 100
      : null;

    const bucket = bucketFor(hours);
    const assetClass = entry.contractType === 'TRADIFI_PERPETUAL' ? 'tradfi' : 'crypto';
    const fails: string[] = [];
    if (side === 0) fails.push('trend4');
    else {
      if (flow3 === null || (side === 1 ? flow3 < RULES.flow.minBuy : flow3 > RULES.flow.maxBuy)) fails.push('flow3');
      if (stopPct !== null) {
        if ((2 * RULES.fees[assetClass]) / (stopPct / 100) > RULES.costGate[assetClass]) fails.push('cost');
        const reach = reachFor(assetClass, bucket, hours);
        if (stopPct > reach.tp1Max || stopPct * 2 > reach.p90) fails.push('reach');
        const [min, max] = RULES.rr[bucket];
        if (stopPct < min || stopPct > max) fails.push('rr');
      } else fails.push('rr');
      if (side === 1 ? btcChg < -RULES.corr.thresholdPct || ethChg < -RULES.corr.thresholdPct : btcChg > RULES.corr.thresholdPct || ethChg > RULES.corr.thresholdPct) fails.push('corr');
    }

    return {
      symbol: entry.symbol,
      side: side === 1 ? 'LONG' : side === -1 ? 'SHORT' : 'NONE',
      // No trend alignment or no stop means no size: never report a high pass for it.
      pass: side === 0 || stopPct === null ? 0 : GATE_IDS.length - fails.length,
      fails,
      hours,
      gates: [...GATE_IDS],
      trend4,
      trend1,
      flow3,
      stopPct,
      atrPct: atr1 ? (atr1 / price) * 100 : null,
      price,
      class: assetClass,
      feeR: stopPct ? (2 * RULES.fees[assetClass]) / (stopPct / 100) : null,
      qv24h: entry.qv24h,
      changePct: entry.changePct
    };
  }
}
