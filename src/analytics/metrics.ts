import type { JournalEntry } from '../journal.js';

export interface TradeRecord {
  ts: number;
  symbol: string;
  class: 'crypto' | 'tradfi';
  playbook: string;
  horizon: string;
  r: number;
  tp1Hit: boolean;
  reason: string;
  slippagePct: number;
  atrPct: number;
}

export interface Metrics {
  n: number;
  winRate: number;
  avgR: number;
  pf: number;
  maxDD: number;
  tp1HitRate: number;
  slRate: number;
  avgSlippagePct: number;
}

export interface GroupedMetrics {
  key: string;
  metrics: Metrics;
}

const tradeRecordQuality = (entry: JournalEntry): number => {
  const payload = entry.payload;
  let score = 0;
  if (Number(payload.fillCount ?? 0) > 0) score += 4;
  if (payload.pnlUsdt !== null && payload.pnlUsdt !== undefined) score += 2;
  if (payload.exit !== null && payload.exit !== undefined) score += 1;
  if (Number(payload.entryFillCount ?? 0) > 0) score += 1;
  return score;
};

/**
 * A plan may have an early minimal record (old code) plus one or more richer
 * backfills. Keep the richest record per plan so exports and metrics do not
 * double count the same trade.
 */
export function dedupeTradeClosedEntries(entries: JournalEntry[]): JournalEntry[] {
  const byPlan = new Map<string, JournalEntry>();
  const indexByPlan = new Map<string, number>();
  const out: JournalEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'trade_closed') { out.push(entry); continue; }
    const key = String(entry.payload.planId ?? entry.refId ?? '');
    if (!key) { out.push(entry); continue; }
    const current = byPlan.get(key);
    if (!current) {
      byPlan.set(key, entry);
      indexByPlan.set(key, out.length);
      out.push(entry);
      continue;
    }
    if (tradeRecordQuality(entry) >= tradeRecordQuality(current)) {
      const index = indexByPlan.get(key);
      if (index !== undefined) out[index] = entry;
      byPlan.set(key, entry);
    }
  }
  return out;
}

export function tradesFromJournal(entries: JournalEntry[]): TradeRecord[] {
  return dedupeTradeClosedEntries(entries)
    .filter((entry) => entry.kind === 'trade_closed')
    .map((entry) => {
      const payload = entry.payload;
      return {
        ts: Number(payload.ts ?? entry.ts),
        symbol: String(payload.symbol ?? ''),
        class: (payload.class === 'tradfi' ? 'tradfi' : 'crypto') as 'crypto' | 'tradfi',
        playbook: String(payload.playbook ?? 'UNKNOWN'),
        horizon: String(payload.horizon ?? 'UNKNOWN'),
        r: Number(payload.r ?? 0),
        tp1Hit: payload.tp1Hit === true,
        reason: String(payload.reason ?? 'UNKNOWN'),
        slippagePct: Number(payload.slippagePct ?? 0),
        atrPct: Number(payload.atrPct ?? 0)
      };
    })
    .sort((a, b) => a.ts - b.ts);
}

export function computeMetrics(trades: TradeRecord[]): Metrics {
  const n = trades.length;
  if (n === 0) {
    return { n: 0, winRate: 0, avgR: 0, pf: 0, maxDD: 0, tp1HitRate: 0, slRate: 0, avgSlippagePct: 0 };
  }
  let grossWin = 0;
  let grossLoss = 0;
  let wins = 0;
  let tp1Hits = 0;
  let sl = 0;
  let slippage = 0;
  let equity = 0;
  let peak = 0;
  let maxDD = 0;

  for (const trade of trades) {
    if (trade.r > 0) { wins += 1; grossWin += trade.r; } else if (trade.r < 0) grossLoss += Math.abs(trade.r);
    if (trade.tp1Hit) tp1Hits += 1;
    if (trade.reason === 'SL') sl += 1;
    slippage += trade.slippagePct;
    equity += trade.r;
    peak = Math.max(peak, equity);
    maxDD = Math.max(maxDD, peak - equity);
  }

  return {
    n,
    winRate: wins / n,
    avgR: trades.reduce((sum, trade) => sum + trade.r, 0) / n,
    pf: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    maxDD,
    tp1HitRate: tp1Hits / n,
    slRate: sl / n,
    avgSlippagePct: slippage / n
  };
}

export function groupMetrics(trades: TradeRecord[], keyOf: (trade: TradeRecord) => string): GroupedMetrics[] {
  const groups = new Map<string, TradeRecord[]>();
  for (const trade of trades) {
    const key = keyOf(trade);
    const list = groups.get(key) ?? [];
    list.push(trade);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .map(([key, list]) => ({ key, metrics: computeMetrics(list) }))
    .sort((a, b) => b.metrics.n - a.metrics.n);
}

export function filterTrades(trades: TradeRecord[], filter: { class?: string; horizon?: string }): TradeRecord[] {
  return trades.filter((trade) => (!filter.class || trade.class === filter.class) && (!filter.horizon || trade.horizon === filter.horizon));
}
