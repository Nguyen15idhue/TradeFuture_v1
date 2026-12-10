import type { Bar } from '../collectors/klines.js';
import { aggregate, closedBars, parseKline } from '../collectors/klines.js';
import type { BinanceClient } from '../binance.js';
import { ema, last } from './indicators.js';

export interface CorrelationSnapshot {
  btcChg1h: number;
  btcChg4h: number;
  ethChg1h: number;
  ethChg4h: number;
  beta: number | null;
  ts: number;
  btcLast?: number;
  ethLast?: number;
  /** P-02: BTC last close is above its EMA20(4h). */
  btcEma20_4h?: number | null;
  btcAboveEma20_4h?: boolean;
  /** P-02: BTC reclaimed EMA20(4h) and 1h momentum is positive. */
  btcReclaim?: boolean;
}

export function pctChange(closes: number[], back: number): number | null {
  if (back <= 0 || closes.length <= back) return null;
  const last = closes[closes.length - 1]!;
  const previous = closes[closes.length - 1 - back]!;
  return previous > 0 ? (last / previous - 1) * 100 : null;
}

/** Beta of symbol returns vs BTC returns over the last `lookback` bars. */
export function beta(symbolCloses: number[], btcCloses: number[], lookback = 30): number | null {
  const length = Math.min(symbolCloses.length, btcCloses.length);
  if (length < lookback + 1) return null;
  const symbolReturns: number[] = [];
  const btcReturns: number[] = [];
  const start = length - lookback;
  for (let i = start; i < length; i++) {
    const symbolPrev = symbolCloses[i - 1]!;
    const btcPrev = btcCloses[i - 1]!;
    if (symbolPrev <= 0 || btcPrev <= 0) continue;
    symbolReturns.push(symbolCloses[i]! / symbolPrev - 1);
    btcReturns.push(btcCloses[i]! / btcPrev - 1);
  }
  if (symbolReturns.length < 5) return null;
  const meanSymbol = symbolReturns.reduce((sum, value) => sum + value, 0) / symbolReturns.length;
  const meanBtc = btcReturns.reduce((sum, value) => sum + value, 0) / btcReturns.length;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < symbolReturns.length; i++) {
    covariance += (symbolReturns[i]! - meanSymbol) * (btcReturns[i]! - meanBtc);
    variance += (btcReturns[i]! - meanBtc) ** 2;
  }
  return variance > 0 ? covariance / variance : null;
}

export function computeCorrelation(symbolBars: Bar[], btcBars: Bar[], ethBars: Bar[], ts = Date.now()): CorrelationSnapshot {
  const symbolCloses = symbolBars.map((bar) => bar.c);
  const btcCloses = btcBars.map((bar) => bar.c);
  const ethCloses = ethBars.map((bar) => bar.c);
  const btcLast = btcCloses.at(-1);
  const btc4h = aggregate(btcBars, 4 * 3_600_000);
  const btcEma20_4h = last(ema(btc4h.map((bar) => bar.c), 20));
  const btcChg1h = pctChange(btcCloses, 1) ?? 0;
  const btcAboveEma20_4h = btcEma20_4h !== null && btcLast !== undefined ? btcLast > btcEma20_4h : false;
  return {
    btcChg1h,
    btcChg4h: pctChange(btcCloses, 4) ?? 0,
    ethChg1h: pctChange(ethCloses, 1) ?? 0,
    ethChg4h: pctChange(ethCloses, 4) ?? 0,
    beta: beta(symbolCloses, btcCloses, 30),
    ts,
    btcLast,
    ethLast: ethCloses.at(-1),
    btcEma20_4h,
    btcAboveEma20_4h,
    btcReclaim: btcAboveEma20_4h && btcChg1h > 0
  };
}

/** True when a long fights a falling BTC (or a short fights a rising BTC). */
export function counterBeta(snapshot: CorrelationSnapshot, side: 1 | -1): boolean {
  return side === 1 ? snapshot.btcChg1h < -0.3 : snapshot.btcChg1h > 0.3;
}

export class CorrelationService {  private readonly cache = new Map<string, { at: number; value: CorrelationSnapshot }>();

  constructor(
    private readonly client: BinanceClient,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  async get(symbol: string): Promise<CorrelationSnapshot> {
    const cached = this.cache.get(symbol);
    if (cached && this.now() - cached.at < this.ttlMs) return cached.value;

    const [symbolRows, btcRows, ethRows] = await Promise.all([
      this.client.getKlines(symbol, '1h', { limit: 100 }),
      this.client.getKlines('BTCUSDT', '1h', { limit: 100 }),
      this.client.getKlines('ETHUSDT', '1h', { limit: 100 })
    ]);
    const now = this.now();
    const toBars = (rows: Array<Array<string | number>>) => closedBars(rows.map(parseKline), now);
    const value = computeCorrelation(toBars(symbolRows), toBars(btcRows), toBars(ethRows), now);
    this.cache.set(symbol, { at: now, value });
    return value;
  }
}
