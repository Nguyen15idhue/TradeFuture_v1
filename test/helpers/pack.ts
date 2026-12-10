import type { FactPack } from '../../src/factpack.js';
import { evaluatePlan } from '../../src/rules/plan.js';
import { sessionAt } from '../../src/sessions.js';

export const NOW = Date.parse('2026-12-09T15:00:00Z');
export const EQUITY = 4855;

export function basePack(patch?: (pack: FactPack) => void): FactPack {
  const pack: FactPack = {
    schemaVersion: 1,
    dataEnv: 'prod',
    execEnv: 'demo',
    source: 'binance',
    symbol: 'BTCUSDT',
    class: 'crypto',
    ts: NOW,
    price: { last: 100, mark: 100, bid: 99.99, ask: 100.01, spreadPct: 0.02 },
    structure: {
      ema20_1h: 99, ema50_1h: 98, ema20_4h: 95, ema50_4h: 90,
      atr1h: 1, atr1hPct: 1, atr4h: 3, atr4hPct: 3, adx1h: 25,
      donchian20High: 101, donchian20Low: 96,
      range20: { low: 96, high: 101, position: 0.8, widthPct: 5 },
      range55: { low: 90, high: 105, position: 0.67, widthPct: 15 },
      swing6: { low: 99, high: 101 }, swing20: { low: 97, high: 102 },
      rsi15: 25, higherLows: 3,
      distEma4hAtr: 1.67, vwapSession: 99
    },
    flow: { taker1: 0.6, taker3: 0.6, taker15: 0.58, cvd: 10, deltaSlope: 0.1, absorption: false, divergence: null },
    derivatives: {
      symbol: 'BTCUSDT',
      funding: { symbol: 'BTCUSDT', fundingRate: 0.0001, markPrice: 100, nextFundingTime: NOW + 3_600_000, ts: NOW },
      oi: { symbol: 'BTCUSDT', ts: NOW, openInterest: 1000, openInterestUsd: 100_000 },
      ls: { symbol: 'BTCUSDT', ts: NOW, longAccount: 0.6, shortAccount: 0.4, ratio: 1.5 },
      topLs: null, oiDelta: { abs: 1, pct: 1 }, fundingBias: 'neutral'
    },
    liquidity: { symbol: 'BTCUSDT', ts: NOW, bidUsd: 5_000_000, askUsd: 5_000_000, imbalancePct: 50, spreadPct: 0.02, thin: false, levels: 20 },
    context: { btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1, session: sessionAt(NOW), newsRisk: false, news: [], newsStatus: 'ok', btcReclaim: true, market: { btcLast: 100, ethLast: 200, btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1, breadth: { at: NOW, hours: 8, scanned: 10, upPct: 60, passPct: 20, pass6Pct: 20, pass7Pct: 10 } }, recentJournal: [], asOf: { price: NOW, depth: NOW, funding: NOW, oi: NOW } },
    contract: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5, maxLeverage: null },
    hash: 'x', valid: true, missing: []
  };
  patch?.(pack);
  return pack;
}

export function validPlan(pack: FactPack = basePack()) {
  return evaluatePlan({ pack, side: 1, horizonHours: 8, equity: EQUITY });
}
