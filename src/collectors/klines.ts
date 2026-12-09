import type { BinanceClient } from '../binance.js';

export type Interval = '1m' | '15m' | '1h' | '4h' | '1d';

export const TF_MS: Record<Interval, number> = {
  '1m': 60_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000
};

export interface Bar {
  t: number;
  closeTime: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  qv: number;
  trades: number;
  takerBuyBase: number;
  takerBuyQuote: number;
}

export interface Gap {
  from: number;
  to: number;
}

export function parseKline(row: Array<string | number>): Bar {
  return {
    t: Number(row[0]),
    closeTime: Number(row[6]),
    o: Number(row[1]),
    h: Number(row[2]),
    l: Number(row[3]),
    c: Number(row[4]),
    v: Number(row[5]),
    qv: Number(row[7]),
    trades: Number(row[8]),
    takerBuyBase: Number(row[9]),
    takerBuyQuote: Number(row[10])
  };
}

/** Binance includes the forming candle; features must only use closed ones. */
export function isClosed(bar: Bar, now = Date.now()): boolean {
  return bar.closeTime < now;
}

export function closedBars(bars: Bar[], now = Date.now()): Bar[] {
  return bars.filter((bar) => isClosed(bar, now));
}

export function aggregate(bars: Bar[], tfMs: number): Bar[] {
  const out: Bar[] = [];
  let current: Bar | null = null;
  for (const bar of bars) {
    const bucket = Math.floor(bar.t / tfMs) * tfMs;
    if (!current || current.t !== bucket) {
      if (current) out.push(current);
      current = { ...bar, t: bucket };
    } else {
      current.h = Math.max(current.h, bar.h);
      current.l = Math.min(current.l, bar.l);
      current.c = bar.c;
      current.v += bar.v;
      current.qv += bar.qv;
      current.trades += bar.trades;
      current.takerBuyBase += bar.takerBuyBase;
      current.takerBuyQuote += bar.takerBuyQuote;
      current.closeTime = Math.max(current.closeTime, bar.closeTime);
    }
  }
  if (current) out.push(current);
  return out;
}

export function findGaps(bars: Bar[], tfMs: number, tolerance = 1.5): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 1; i < bars.length; i++) {
    const previous = bars[i - 1];
    const current = bars[i];
    if (!previous || !current) continue;
    if (current.t - previous.t > tfMs * tolerance) gaps.push({ from: previous.closeTime, to: current.t });
  }
  return gaps;
}

export interface FetchKlinesOptions {
  startTime?: number;
  endTime?: number;
  limit?: number;
}

export async function fetchKlines(
  client: BinanceClient,
  symbol: string,
  interval: Interval,
  options: FetchKlinesOptions = {}
): Promise<Bar[]> {
  const limit = options.limit ?? 1500;
  const endTime = options.endTime ?? Date.now();
  const startTime = options.startTime;

  if (startTime === undefined) {
    const rows = await client.getKlines(symbol, interval, { limit, endTime });
    return rows.map(parseKline);
  }

  const out = new Map<number, Bar>();
  let from = startTime;
  for (let guard = 0; guard < 100 && from < endTime; guard++) {
    const rows = await client.getKlines(symbol, interval, { startTime: from, endTime, limit });
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const bar = parseKline(row);
      out.set(bar.t, bar);
    }
    const last = Number(rows[rows.length - 1]?.[0] ?? 0);
    if (!last || last <= from) break;
    from = last + TF_MS[interval];
    if (rows.length < limit) break;
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

/** Backfill `days` of closed candles; the forming candle is always dropped. */
export async function collectKlines(
  client: BinanceClient,
  symbol: string,
  interval: Interval,
  days = 240,
  now = Date.now()
): Promise<Bar[]> {
  const startTime = now - days * 86_400_000;
  const bars = await fetchKlines(client, symbol, interval, { startTime, endTime: now });
  return closedBars(bars, now);
}
