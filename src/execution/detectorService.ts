import type { BinanceClient } from '../binance.js';
import type { FactPackService } from '../factpack.js';
import type { TradePlan } from '../rules/plan.js';
import { closedBars, parseKline, type Bar } from '../collectors/klines.js';
import { detectSweep } from './detector.js';
import { classifyEvent, type ClassifiedEvent } from './classifier.js';

export interface DetectorServiceDeps {
  client: BinanceClient;
  factPack: FactPackService;
  now?: () => number;
}

const wickWide = (bars: Bar[], atr1h: number): boolean => {
  const bar = bars.at(-1);
  if (!bar || !(atr1h > 0)) return false;
  const range = bar.h - bar.l;
  if (!(range > 0) || range < 0.3 * atr1h) return false;
  const lower = Math.min(bar.o, bar.c) - bar.l;
  const upper = bar.h - Math.max(bar.o, bar.c);
  return lower >= 0.6 * range || upper >= 0.6 * range;
};

/** C-02/C-03: fetch only what the detector needs, then classify. Shadow only. */
export class DetectorService {
  private readonly now: () => number;

  constructor(private readonly deps: DetectorServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  async detect(plan: TradePlan): Promise<ClassifiedEvent | null> {
    const pack = await this.deps.factPack.build(plan.symbol);
    const now = this.now();
    const [rows15, rows1h, btc15] = await Promise.all([
      this.deps.client.getKlines(plan.symbol, '15m', { limit: 60 }),
      this.deps.client.getKlines(plan.symbol, '1h', { limit: 60 }),
      this.deps.client.getKlines('BTCUSDT', '15m', { limit: 60 }).catch(() => [])
    ]);
    const bars15 = closedBars(rows15.map(parseKline), now);
    const bars1h = closedBars(rows1h.map(parseKline), now);
    const btcBars = closedBars(btc15.map(parseKline), now);
    const atr1h = pack.structure.atr1h;
    const swing = pack.structure.swing6 ?? pack.structure.swing20;
    if (!atr1h || !swing || bars15.length < 2) return null;
    const prior = bars15.slice(-21, -1);
    const volumeAvg20 = prior.length > 0 ? prior.reduce((sum, bar) => sum + bar.v, 0) / prior.length : 0;
    const event = detectSweep({
      symbol: plan.symbol,
      side: plan.side,
      bars15,
      atr1h,
      swingLow: swing.low,
      swingHigh: swing.high,
      volumeAvg20,
      taker15: pack.flow.taker15,
      cvdDelta: pack.flow.deltaSlope,
      oiDeltaPct: pack.derivatives.oiDelta?.pct ?? null,
      btcWick: wickWide(btcBars, atr1h),
      newsId: pack.context.newsRisk ? pack.context.news[0]?.id ?? null : null
    });
    if (!event) return null;
    return classifyEvent({
      event,
      bars15,
      bars1h,
      swingLow: swing.low,
      swingHigh: swing.high,
      flow3: pack.flow.taker3,
      btcChg1h: pack.context.market.btcChg1h,
      beta: pack.context.market.beta,
      newsId: pack.context.newsRisk ? pack.context.news[0]?.id ?? null : null,
      newsKnown: pack.context.newsStatus === 'ok',
      btcKnown: pack.context.market.btcLast !== null
    });
  }
}
