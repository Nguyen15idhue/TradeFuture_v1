import type { AggTrade } from '../binance.js';
import type { Bar } from '../collectors/klines.js';

export function takerRatio(bars: Bar[], n: number): number | null {
  if (n <= 0 || bars.length < n) return null;
  const slice = bars.slice(-n);
  const quote = slice.reduce((sum, bar) => sum + bar.qv, 0);
  const buy = slice.reduce((sum, bar) => sum + bar.takerBuyQuote, 0);
  return quote > 0 ? buy / quote : null;
}

/** CVD in base units: taker buy adds, taker sell subtracts. */
export function cvd(trades: AggTrade[]): number {
  return trades.reduce((sum, trade) => sum + (trade.m ? -Number(trade.q) : Number(trade.q)), 0);
}

/** Slope of a linear fit, normalized by mean absolute value. */
export function deltaSlope(series: number[]): number {
  if (series.length < 2) return 0;
  const n = series.length;
  const meanX = (n - 1) / 2;
  const meanY = series.reduce((sum, value) => sum + value, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i++) {
    numerator += (i - meanX) * (series[i]! - meanY);
    denominator += (i - meanX) ** 2;
  }
  if (denominator === 0) return 0;
  const scale = series.reduce((sum, value) => sum + Math.abs(value), 0) / n || 1;
  return numerator / denominator / scale;
}

/** High volume with opposite taker flow to the candle direction. */
export function absorption(bars: Bar[], averagePeriod = 20): boolean {
  const last = bars[bars.length - 1];
  if (!last || bars.length < 3) return false;
  const window = bars.slice(-Math.min(averagePeriod, bars.length));
  const averageVolume = window.reduce((sum, bar) => sum + bar.v, 0) / window.length;
  const buyRatio = last.qv > 0 ? last.takerBuyQuote / last.qv : 0.5;
  const heavy = last.v > averageVolume * 1.5;
  if (!heavy) return false;
  return (last.c < last.o && buyRatio > 0.55) || (last.c > last.o && buyRatio < 0.45);
}

/** Price/flow divergence using per-candle taker delta as the flow proxy. */
export function flowDivergence(bars: Bar[], lookback = 15): 'bullish' | 'bearish' | null {
  if (bars.length < lookback) return null;
  const slice = bars.slice(-lookback);
  const priceSlope = deltaSlope(slice.map((bar) => bar.c));
  const flowSlope = deltaSlope(slice.map((bar) => bar.takerBuyQuote - (bar.qv - bar.takerBuyQuote)));
  if (priceSlope < -0.001 && flowSlope > 0.001) return 'bullish';
  if (priceSlope > 0.001 && flowSlope < -0.001) return 'bearish';
  return null;
}
