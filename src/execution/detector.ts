import type { Bar } from '../collectors/klines.js';

export interface SweepEvent {
  symbol: string;
  side: 1 | -1;
  ts: number;
  wickAtr: number;
  wickRatio: number;
  closePosition: number;
  volumeRatio: number;
  taker15: number | null;
  cvdDelta: number;
  oiDeltaPct: number | null;
  reclaim: boolean;
  marketWide: boolean;
  newsId: string | null;
}

export interface DetectorInput {
  symbol: string;
  side: 1 | -1;
  bars15: Bar[];
  atr1h: number;
  swingLow: number;
  swingHigh: number;
  volumeAvg20: number;
  taker15: number | null;
  cvdDelta: number;
  oiDeltaPct: number | null;
  btcWick: boolean;
  newsId: string | null;
  now?: number;
}

/**
 * C-02: detect a sweep on the last *closed* 15m bar. This function only observes;
 * it never places or cancels an order.
 */
export function detectSweep(input: DetectorInput): SweepEvent | null {
  const bar = input.bars15.at(-1);
  if (!bar || !(input.atr1h > 0) || !(input.volumeAvg20 > 0)) return null;
  const range = bar.h - bar.l;
  if (!(range > 0)) return null;
  const volumeRatio = bar.v / input.volumeAvg20;

  if (input.side === 1) {
    const lowerWick = Math.min(bar.o, bar.c) - bar.l;
    const closePosition = (bar.c - bar.l) / range;
    const wickAtr = (input.swingLow - bar.l) / input.atr1h;
    const reclaim = bar.c > input.swingLow;
    const pass = wickAtr >= 0.3
      && lowerWick >= 0.6 * range
      && reclaim
      && closePosition >= 0.5
      && volumeRatio >= 1.5
      && (input.taker15 ?? 0) >= 0.55
      && input.cvdDelta > 0;
    if (!pass) return null;
    return {
      symbol: input.symbol,
      side: 1,
      ts: bar.closeTime,
      wickAtr,
      wickRatio: lowerWick / range,
      closePosition,
      volumeRatio,
      taker15: input.taker15,
      cvdDelta: input.cvdDelta,
      oiDeltaPct: input.oiDeltaPct,
      reclaim,
      marketWide: input.btcWick,
      newsId: input.newsId
    };
  }

  const upperWick = bar.h - Math.max(bar.o, bar.c);
  const closePosition = (bar.h - bar.c) / range;
  const wickAtr = (bar.h - input.swingHigh) / input.atr1h;
  const reclaim = bar.c < input.swingHigh;
  const pass = wickAtr >= 0.3
    && upperWick >= 0.6 * range
    && reclaim
    && closePosition >= 0.5
    && volumeRatio >= 1.5
    && (input.taker15 ?? 1) <= 0.45
    && input.cvdDelta < 0;
  if (!pass) return null;
  return {
    symbol: input.symbol,
    side: -1,
    ts: bar.closeTime,
    wickAtr,
    wickRatio: upperWick / range,
    closePosition,
    volumeRatio,
    taker15: input.taker15,
    cvdDelta: input.cvdDelta,
    oiDeltaPct: input.oiDeltaPct,
    reclaim,
    marketWide: input.btcWick,
    newsId: input.newsId
  };
}
