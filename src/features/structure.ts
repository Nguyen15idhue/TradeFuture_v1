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
