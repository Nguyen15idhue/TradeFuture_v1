import type { Bar } from '../collectors/klines.js';

export interface RangeInfo {
  low: number;
  high: number;
  position: number;
  widthPct: number;
}

export function rangeInfo(bars: Bar[], period: number): RangeInfo | null {
  if (period <= 0 || bars.length < period) return null;
  const slice = bars.slice(-period);
  const high = Math.max(...slice.map((bar) => bar.h));
  const low = Math.min(...slice.map((bar) => bar.l));
  const close = slice[slice.length - 1]!.c;
  const width = high - low;
  return {
    low,
    high,
    position: width > 0 ? (close - low) / width : 0.5,
    widthPct: close > 0 ? (width / close) * 100 : 0
  };
}

export function swingHighLow(bars: Bar[], lookback: number): { high: number; low: number } | null {
  if (lookback <= 0 || bars.length < lookback) return null;
  const slice = bars.slice(-lookback);
  return { high: Math.max(...slice.map((bar) => bar.h)), low: Math.min(...slice.map((bar) => bar.l)) };
}

/** Signed distance from price to EMA in ATR units (null if inputs missing). */
export function distanceAtr(price: number, emaValue: number | null, atrValue: number | null): number | null {
  if (emaValue === null || atrValue === null || atrValue <= 0) return null;
  return (price - emaValue) / atrValue;
}

/**
 * P-02: length of the latest strictly-increasing run of local swing lows.
 * XRP 0.7954 → 0.7961 → 0.7975 returns 3.
 */
export function higherLows(bars: Bar[], lookback = 12): number {
  const slice = bars.slice(-Math.max(3, lookback));
  const lows: number[] = [];
  for (let i = 1; i < slice.length - 1; i += 1) {
    const current = slice[i]!;
    const previous = slice[i - 1]!;
    const next = slice[i + 1]!;
    if (current.l <= previous.l && current.l <= next.l) lows.push(current.l);
  }
  if (lows.length === 0) return 0;
  const lastClose = bars.at(-1)?.c;
  // A closed bar below the latest higher-low invalidates the sequence; a wick does not.
  if (lastClose !== undefined && lastClose < lows[lows.length - 1]!) return 0;
  let run = 1;
  for (let i = 1; i < lows.length; i += 1) {
    run = lows[i]! > lows[i - 1]! ? run + 1 : 1;
  }
  return run;
}
