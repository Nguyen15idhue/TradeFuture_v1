import type { Depth } from '../binance.js';

export interface DepthOptions {
  levels?: number;
  minUsd?: number;
  maxSpreadPct?: number;
}

export interface DepthSummary {
  symbol: string;
  ts: number;
  bidUsd: number;
  askUsd: number;
  imbalancePct: number;
  spreadPct: number;
  thin: boolean;
  levels: number;
}

export function summarizeDepth(symbol: string, depth: Depth, options: DepthOptions = {}, now = Date.now()): DepthSummary {
  const levels = options.levels ?? 20;
  const minUsd = options.minUsd ?? 2_000_000;
  const maxSpreadPct = options.maxSpreadPct ?? 0.05;

  const sumUsd = (rows: Array<[string, string]>): number =>
    rows.slice(0, levels).reduce((total, [price, qty]) => total + Number(price) * Number(qty), 0);

  const bidUsd = sumUsd(depth.bids);
  const askUsd = sumUsd(depth.asks);
  const bestBid = Number(depth.bids[0]?.[0] ?? 0);
  const bestAsk = Number(depth.asks[0]?.[0] ?? 0);
  const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const spreadPct = mid > 0 ? ((bestAsk - bestBid) / mid) * 100 : 100;
  const total = bidUsd + askUsd;

  return {
    symbol,
    ts: now,
    bidUsd,
    askUsd,
    imbalancePct: total > 0 ? (bidUsd / total) * 100 : 50,
    spreadPct,
    thin: bidUsd < minUsd || askUsd < minUsd || spreadPct > maxSpreadPct,
    levels
  };
}
