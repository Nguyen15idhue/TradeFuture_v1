import type { JournalEntry } from '../journal.js';
import { dedupeTradeClosedEntries } from './metrics.js';

export type ReportPeriod = 'day' | 'week' | 'month' | '3m' | '6m' | '1y';

export const REPORT_PERIODS: ReportPeriod[] = ['day', 'week', 'month', '3m', '6m', '1y'];

const DAY_MS = 86_400_000;

export function parsePeriod(value: unknown): ReportPeriod {
  const raw = String(value ?? '').toLowerCase();
  return (REPORT_PERIODS as string[]).includes(raw) ? raw as ReportPeriod : 'month';
}

export function periodStart(period: ReportPeriod, now = Date.now()): number {
  switch (period) {
    case 'day': return now - DAY_MS;
    case 'week': return now - 7 * DAY_MS;
    case 'month': return now - 30 * DAY_MS;
    case '3m': return now - 90 * DAY_MS;
    case '6m': return now - 180 * DAY_MS;
    case '1y': return now - 365 * DAY_MS;
  }
}

export interface TradeFillView {
  id: number;
  orderId: number;
  side: string;
  price: number;
  qty: number;
  realizedPnl: number;
  commission: number;
  time: number;
}

export interface TradeView {
  id: number;
  refId?: string;
  symbol: string;
  side: string;
  tier: string;
  reason: string;
  source: string;
  openedAt: number | null;
  closedAt: number;
  holdMs: number | null;
  entry: number;
  exit: number | null;
  qty: number;
  sl: number;
  tp1: number;
  tp2: number;
  riskPct: number;
  r: number;
  pnlUsdt: number | null;
  feesUsdt: number | null;
  fundingUsdt: number | null;
  netPnlUsdt: number | null;
  tp1Hit: boolean;
  fillCount: number;
  entryFillCount: number;
  entryFills: TradeFillView[];
  fills: TradeFillView[];
}

export interface ReportMetrics {
  n: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  lossRate: number;
  grossProfit: number;
  grossLoss: number;
  netPnl: number;
  fees: number;
  funding: number;
  profitFactor: number | null;
  roiPct: number;
  avgR: number;
  expectancyR: number;
  sharpe: number;
  mddUsdt: number;
  mddPct: number;
  avgHoldMs: number;
  tp1HitRate: number;
  slRate: number;
  bestTrade: number;
  worstTrade: number;
}

export interface EquityPoint {
  ts: number;
  net: number;
  cum: number;
}

export interface DailyPoint {
  date: string;
  net: number;
  n: number;
  wins: number;
  losses: number;
}

export interface SymbolReport {
  symbol: string;
  n: number;
  net: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface ReasonReport {
  reason: string;
  n: number;
  net: number;
}

export interface ReportPayload {
  period: ReportPeriod;
  from: number;
  to: number;
  equity: number;
  metrics: ReportMetrics;
  equityCurve: EquityPoint[];
  daily: DailyPoint[];
  bySymbol: SymbolReport[];
  byReason: ReasonReport[];
  trades: TradeView[];
}

const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const num = (value: unknown): number => numberOrNull(value) ?? 0;

const mapFills = (value: unknown): TradeFillView[] => {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const fill = (item ?? {}) as Record<string, unknown>;
    return {
      id: num(fill.id),
      orderId: num(fill.orderId),
      side: String(fill.side ?? ''),
      price: num(fill.price),
      qty: num(fill.qty),
      realizedPnl: num(fill.realizedPnl),
      commission: num(fill.commission),
      time: num(fill.time)
    };
  });
};

export function toTradeView(entry: JournalEntry): TradeView {
  const payload = entry.payload;
  const closedAt = num(payload.closedAt) || entry.ts;
  const openedAt = numberOrNull(payload.openedAt);
  const net = numberOrNull(payload.netPnlUsdt) ?? numberOrNull(payload.pnlUsdt);
  return {
    id: entry.id,
    refId: entry.refId,
    symbol: String(payload.symbol ?? ''),
    side: String(payload.side ?? ''),
    tier: String(payload.tier ?? 'UNKNOWN'),
    reason: String(payload.reason ?? 'UNKNOWN'),
    source: String(payload.source ?? 'unknown'),
    openedAt,
    closedAt,
    holdMs: numberOrNull(payload.holdMs) ?? (openedAt ? Math.max(0, closedAt - openedAt) : null),
    entry: num(payload.entry),
    exit: numberOrNull(payload.exit),
    qty: num(payload.qty),
    sl: num(payload.sl),
    tp1: num(payload.tp1),
    tp2: num(payload.tp2),
    riskPct: num(payload.riskPct),
    r: num(payload.r),
    pnlUsdt: numberOrNull(payload.pnlUsdt),
    feesUsdt: numberOrNull(payload.feesUsdt),
    fundingUsdt: numberOrNull(payload.fundingUsdt),
    netPnlUsdt: net,
    tp1Hit: payload.tp1Hit === true,
    fillCount: num(payload.fillCount),
    entryFillCount: num(payload.entryFillCount),
    entryFills: mapFills(payload.entryFills),
    fills: mapFills(payload.fills)
  };
}

export function tradeViews(
  entries: JournalEntry[],
  period: ReportPeriod,
  symbol?: string,
  now = Date.now()
): TradeView[] {
  const from = periodStart(period, now);
  return dedupeTradeClosedEntries(entries)
    .filter((entry) => entry.kind === 'trade_closed')
    .map(toTradeView)
    .filter((trade) => trade.closedAt >= from && trade.closedAt <= now
      && (!symbol || trade.symbol === symbol))
    .sort((left, right) => left.closedAt - right.closedAt);
}

const metricsFor = (trades: TradeView[], equity: number): ReportMetrics => {
  const n = trades.length;
  if (n === 0) {
    return {
      n: 0, wins: 0, losses: 0, breakeven: 0, winRate: 0, lossRate: 0,
      grossProfit: 0, grossLoss: 0, netPnl: 0, fees: 0, funding: 0,
      profitFactor: null, roiPct: 0, avgR: 0, expectancyR: 0, sharpe: 0,
      mddUsdt: 0, mddPct: 0, avgHoldMs: 0, tp1HitRate: 0, slRate: 0,
      bestTrade: 0, worstTrade: 0
    };
  }
  const netOf = (trade: TradeView): number => trade.netPnlUsdt ?? trade.pnlUsdt ?? 0;
  const wins = trades.filter((trade) => netOf(trade) > 0);
  const losses = trades.filter((trade) => netOf(trade) < 0);
  const grossProfit = wins.reduce((sum, trade) => sum + netOf(trade), 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + netOf(trade), 0));
  const netPnl = trades.reduce((sum, trade) => sum + netOf(trade), 0);
  const fees = trades.reduce((sum, trade) => sum + (trade.feesUsdt ?? 0), 0);
  const funding = trades.reduce((sum, trade) => sum + (trade.fundingUsdt ?? 0), 0);
  const rValues = trades.map((trade) => trade.r);
  const avgR = rValues.reduce((sum, value) => sum + value, 0) / n;
  const variance = rValues.reduce((sum, value) => sum + (value - avgR) ** 2, 0) / n;
  const sd = Math.sqrt(variance);
  const sharpe = sd > 0 ? (avgR / sd) * Math.sqrt(n) : 0;
  let cum = 0;
  let peak = 0;
  let mdd = 0;
  for (const trade of trades) {
    cum += netOf(trade);
    peak = Math.max(peak, cum);
    mdd = Math.max(mdd, peak - cum);
  }
  const holds = trades.map((trade) => trade.holdMs).filter((value): value is number => value !== null);
  return {
    n,
    wins: wins.length,
    losses: losses.length,
    breakeven: n - wins.length - losses.length,
    winRate: wins.length / n,
    lossRate: losses.length / n,
    grossProfit,
    grossLoss,
    netPnl,
    fees,
    funding,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    roiPct: equity > 0 ? (netPnl / equity) * 100 : 0,
    avgR,
    expectancyR: avgR,
    sharpe,
    mddUsdt: mdd,
    mddPct: equity > 0 ? (mdd / equity) * 100 : 0,
    avgHoldMs: holds.length ? holds.reduce((sum, value) => sum + value, 0) / holds.length : 0,
    tp1HitRate: trades.filter((trade) => trade.tp1Hit).length / n,
    slRate: trades.filter((trade) => trade.reason === 'SL').length / n,
    bestTrade: Math.max(...trades.map(netOf)),
    worstTrade: Math.min(...trades.map(netOf))
  };
};

export function buildReport(
  entries: JournalEntry[],
  period: ReportPeriod,
  symbol: string | undefined,
  equity: number,
  now = Date.now()
): ReportPayload {
  const from = periodStart(period, now);
  const trades = tradeViews(entries, period, symbol, now);
  const metrics = metricsFor(trades, equity);
  let cum = 0;
  const equityCurve: EquityPoint[] = trades.map((trade) => {
    const net = trade.netPnlUsdt ?? trade.pnlUsdt ?? 0;
    cum += net;
    return { ts: trade.closedAt, net, cum };
  });
  const dailyMap = new Map<string, DailyPoint>();
  for (const trade of trades) {
    const date = new Date(trade.closedAt).toISOString().slice(0, 10);
    const point = dailyMap.get(date) ?? { date, net: 0, n: 0, wins: 0, losses: 0 };
    const net = trade.netPnlUsdt ?? trade.pnlUsdt ?? 0;
    point.net += net;
    point.n += 1;
    if (net > 0) point.wins += 1;
    if (net < 0) point.losses += 1;
    dailyMap.set(date, point);
  }
  const bySymbolMap = new Map<string, SymbolReport>();
  for (const trade of trades) {
    const point = bySymbolMap.get(trade.symbol) ?? { symbol: trade.symbol, n: 0, net: 0, wins: 0, losses: 0, winRate: 0 };
    const net = trade.netPnlUsdt ?? trade.pnlUsdt ?? 0;
    point.n += 1;
    point.net += net;
    if (net > 0) point.wins += 1;
    if (net < 0) point.losses += 1;
    bySymbolMap.set(trade.symbol, point);
  }
  const byReasonMap = new Map<string, ReasonReport>();
  for (const trade of trades) {
    const point = byReasonMap.get(trade.reason) ?? { reason: trade.reason, n: 0, net: 0 };
    point.n += 1;
    point.net += trade.netPnlUsdt ?? trade.pnlUsdt ?? 0;
    byReasonMap.set(trade.reason, point);
  }
  return {
    period,
    from,
    to: now,
    equity,
    metrics,
    equityCurve,
    daily: [...dailyMap.values()].sort((left, right) => left.date.localeCompare(right.date)),
    bySymbol: [...bySymbolMap.values()]
      .map((item) => ({ ...item, winRate: item.n > 0 ? item.wins / item.n : 0 }))
      .sort((left, right) => right.net - left.net),
    byReason: [...byReasonMap.values()].sort((left, right) => right.n - left.n),
    trades: trades.slice(-200)
  };
}
