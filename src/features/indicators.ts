import type { Bar } from '../collectors/klines.js';

export type Series = Array<number | null>;

export function ema(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i]!;
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

const trueRange = (bars: Bar[], index: number): number => {
  const bar = bars[index]!;
  const previous = bars[index - 1]!;
  return Math.max(bar.h - bar.l, Math.abs(bar.h - previous.c), Math.abs(bar.l - previous.c));
};

export function atr(bars: Bar[], period = 14): Series {
  const out: Series = new Array(bars.length).fill(null);
  if (period <= 0 || bars.length <= period) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trueRange(bars, i);
  let value = sum / period;
  out[period] = value;
  for (let i = period + 1; i < bars.length; i++) {
    value = (value * (period - 1) + trueRange(bars, i)) / period;
    out[i] = value;
  }
  return out;
}

/** Wilder ADX(14). Null until 2*period bars. */
export function adx(bars: Bar[], period = 14): Series {
  const out: Series = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return out;

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!;
    const previous = bars[i - 1]!;
    const up = bar.h - previous.h;
    const down = previous.l - bar.l;
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
    tr.push(trueRange(bars, i));
  }

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  for (let i = 0; i < period; i++) {
    trSum += tr[i]!;
    plusSum += plusDm[i]!;
    minusSum += minusDm[i]!;
  }

  const dx: number[] = [];
  const pushDx = (): void => {
    const plusDi = trSum > 0 ? (100 * plusSum) / trSum : 0;
    const minusDi = trSum > 0 ? (100 * minusSum) / trSum : 0;
    const total = plusDi + minusDi;
    dx.push(total > 0 ? (100 * Math.abs(plusDi - minusDi)) / total : 0);
  };
  pushDx();

  for (let i = period; i < tr.length; i++) {
    trSum = trSum - trSum / period + tr[i]!;
    plusSum = plusSum - plusSum / period + plusDm[i]!;
    minusSum = minusSum - minusSum / period + minusDm[i]!;
    pushDx();
  }

  let value = 0;
  for (let i = 0; i < period; i++) value += dx[i]!;
  value /= period;
  // First ADX belongs to bar (2*period - 1); the loop below starts at the next bar.
  out[period * 2 - 1] = value;
  for (let i = period; i < dx.length; i++) {
    value = (value * (period - 1) + dx[i]!) / period;
    out[i + period] = value;
  }
  return out;
}

export function donchian(bars: Bar[], period: number): { upper: Series; lower: Series } {
  const upper: Series = new Array(bars.length).fill(null);
  const lower: Series = new Array(bars.length).fill(null);
  if (period <= 0) return { upper, lower };
  for (let i = period - 1; i < bars.length; i++) {
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      high = Math.max(high, bars[j]!.h);
      low = Math.min(low, bars[j]!.l);
    }
    upper[i] = high;
    lower[i] = low;
  }
  return { upper, lower };
}

export function vwap(bars: Bar[], fromIndex = 0): number | null {
  let priceVolume = 0;
  let volume = 0;
  for (let i = Math.max(0, fromIndex); i < bars.length; i++) {
    const bar = bars[i]!;
    const typical = (bar.h + bar.l + bar.c) / 3;
    priceVolume += typical * bar.v;
    volume += bar.v;
  }
  return volume > 0 ? priceVolume / volume : null;
}

export function sessionStart(ts: number, startHourUtc = 0): number {
  const date = new Date(ts);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), startHourUtc);
}

export function vwapSession(bars: Bar[], ts: number, startHourUtc = 0): number | null {
  const start = sessionStart(ts, startHourUtc);
  const index = bars.findIndex((bar) => bar.t >= start);
  return index < 0 ? null : vwap(bars, index);
}

export function last<T>(series: Array<T | null>): T | null {
  for (let i = series.length - 1; i >= 0; i--) {
    const value = series[i];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** P-02: Wilder RSI. Null until `period` changes are available. */
export function rsi(values: number[], period = 14): Series {
  const out: Series = new Array(values.length).fill(null);
  if (period <= 0 || values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = values[i]! - values[i - 1]!;
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i++) {
    const delta = values[i]! - values[i - 1]!;
    const up = delta > 0 ? delta : 0;
    const down = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + up) / period;
    avgLoss = (avgLoss * (period - 1) + down) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
