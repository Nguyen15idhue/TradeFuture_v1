import type { BinanceClient } from '../binance.js';
import { aggregate, closedBars, parseKline, type Bar } from '../collectors/klines.js';
import { atr, ema, last } from '../features/indicators.js';
import { swingHighLow } from '../features/structure.js';
import { RULES, bucketFor, reachFor, type Side } from '../rules/config.js';
import type { UniverseEntry } from '../universe.js';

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

export interface ScanOptions {
  limit?: number;
  concurrency?: number;
  /** H-05: default 8h. */
  hours?: number;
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

export class UniverseScanner {
  constructor(
    private readonly client: BinanceClient,
    private readonly now: () => number = Date.now
  ) {}

  async scan(entries: UniverseEntry[], options: ScanOptions = {}): Promise<ScanRow[]> {
    const limit = Math.max(1, Math.min(entries.length, options.limit ?? 120));
    const concurrency = Math.max(1, Math.min(16, options.concurrency ?? 8));
    const hours = Number.isFinite(options.hours) && (options.hours ?? 0) > 0 ? options.hours! : 8;
    const now = this.now();

    const [btcRows, ethRows] = await Promise.all([
      this.client.getKlines('BTCUSDT', '1h', { limit: 12 }).catch(() => []),
      this.client.getKlines('ETHUSDT', '1h', { limit: 12 }).catch(() => [])
    ]);
    const btcChg = change(closedBars(btcRows.map(parseKline), now));
    const ethChg = change(closedBars(ethRows.map(parseKline), now));

    const selected = entries.slice(0, limit);
    const rows: ScanRow[] = [];
    for (let index = 0; index < selected.length; index += concurrency) {
      const chunk = selected.slice(index, index + concurrency);
      const results = await Promise.all(chunk.map((entry) => this.scanOne(entry, now, btcChg, ethChg, hours)));
      for (const row of results) if (row) rows.push(row);
    }
    return rows.sort((a, b) => b.pass - a.pass || b.qv24h - a.qv24h);
  }

  private async scanOne(entry: UniverseEntry, now: number, btcChg: number, ethChg: number, hours: number): Promise<ScanRow | null> {
    try {
      // 240 nến 1h → 60 nến 4h: đủ cho EMA50(4h); 120 nến chỉ cho 30 nến 4h nên EMA50 luôn null.
      const rows = await this.client.getKlines(entry.symbol, '1h', { limit: 240 });
      const bars = closedBars(rows.map(parseKline), now);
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
    } catch {
      return null;
    }
  }
}
