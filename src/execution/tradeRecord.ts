import type { PrivateClient, UserTradeRow } from '../exchange/private.js';
import type { Journal } from '../journal.js';
import type { StoredPlan } from '../commands/planStore.js';

export type CloseSource = 'monitor' | 'manual' | 'external' | 'backfill';

export interface ClosingFills {
  qty: number;
  exit: number;
  realizedPnl: number;
  /** Entry commission + exit commission. */
  commission: number;
  entryCommission: number;
  exitCommission: number;
  commissionAsset: string | null;
  funding: number | null;
  entryFills: UserTradeRow[];
  fills: UserTradeRow[];
  firstFillAt: number | null;
  lastFillAt: number | null;
  complete: boolean;
}

export interface RecordCloseInput {
  journal?: Pick<Journal, 'append' | 'list'> | null;
  client?: PrivateClient | null;
  stored: StoredPlan;
  /** `AUTO` infers SL/TP from the actual exit price. */
  reason: string;
  /** Omit to use the last fill time (backfill), otherwise the close time. */
  closedAt?: number;
  source: CloseSource;
  exitPrice?: number | null;
  priceBasis?: string;
  rAtDecision?: number | null;
  tp1Hit?: boolean;
  /** Binance can lag a fill by a moment; retry the trade read a few times. */
  attempts?: number;
  /** Append even when a record for this plan already exists (backfill). */
  force?: boolean;
  /** D2 checkpoint decision: r, broken, level, buffer, hardR, trigger. */
  checkpoint?: Record<string, unknown>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const num = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Read the fills that closed this plan. Only trades on the closing side after
 * the plan opened are used, and the sum is capped at the plan quantity so a
 * later position on the same symbol cannot leak into this record.
 */
export async function readClosingFills(
  client: PrivateClient | null | undefined,
  stored: StoredPlan,
  attempts = 3
): Promise<ClosingFills | null> {
  if (!client || typeof client.getUserTrades !== 'function') return null;
  const plan = stored.plan;
  const openedAt = stored.enteredAt ?? stored.createdAt;
  const closeSide = plan.side === 1 ? 'SELL' : 'BUY';
  const entrySide = plan.side === 1 ? 'BUY' : 'SELL';
  const planQty = Math.abs(num(plan.qty));
  let selected: UserTradeRow[] = [];
  let allTrades: UserTradeRow[] = [];
  let complete = false;

  for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
    try {
      allTrades = await client.getUserTrades(plan.symbol, { startTime: Math.max(0, openedAt - 60_000), limit: 500 });
    } catch {
      allTrades = [];
    }
    const closing = allTrades
      .filter((trade) => trade.side === closeSide && num(trade.qty) > 0 && num(trade.time) >= openedAt - 1_000)
      .sort((left, right) => num(left.time) - num(right.time));
    selected = [];
    let remaining = planQty > 0 ? planQty : Number.POSITIVE_INFINITY;
    for (const trade of closing) {
      if (remaining <= 1e-9) break;
      selected.push(trade);
      remaining -= num(trade.qty);
    }
    complete = planQty <= 0 ? selected.length > 0 : planQty - remaining >= planQty * 0.999;
    if (complete || selected.length > 0) break;
    if (attempt < attempts - 1) await sleep(500);
  }

  if (selected.length === 0) return null;
  const qty = selected.reduce((sum, trade) => sum + num(trade.qty), 0);
  if (!(qty > 0)) return null;
  const exit = selected.reduce((sum, trade) => sum + num(trade.price) * num(trade.qty), 0) / qty;
  const realizedPnl = selected.reduce((sum, trade) => sum + num(trade.realizedPnl), 0);
  const exitCommission = selected.reduce((sum, trade) => sum + num(trade.commission), 0);

  // The entry commission is part of the trade cost too. Entry fills are on the
  // opposite side and happen around enteredAt (markLive runs after the fill).
  const entryCandidates = allTrades
    .filter((trade) => trade.side === entrySide && num(trade.qty) > 0
      && num(trade.time) >= openedAt - 60_000 && num(trade.time) <= openedAt + 30_000)
    .sort((left, right) => num(left.time) - num(right.time));
  const entryFills: UserTradeRow[] = [];
  let entryRemaining = planQty > 0 ? planQty : Number.POSITIVE_INFINITY;
  for (const trade of entryCandidates) {
    if (entryRemaining <= 1e-9) break;
    entryFills.push(trade);
    entryRemaining -= num(trade.qty);
  }
  const entryCommission = entryFills.reduce((sum, trade) => sum + num(trade.commission), 0);
  const commission = entryCommission + exitCommission;
  const commissionAssets = new Set([...entryFills, ...selected].map((trade) => trade.commissionAsset).filter(Boolean));
  const commissionAsset = commissionAssets.size === 1 ? [...commissionAssets][0]! : null;

  let funding: number | null = null;
  if (typeof client.getIncome === 'function') {
    try {
      const income = await client.getIncome(plan.symbol, {
        startTime: Math.max(0, openedAt - 1_000),
        incomeType: 'FUNDING_FEE',
        limit: 1000
      });
      funding = income.reduce((sum, row) => sum + num(row.income), 0);
    } catch {
      funding = null;
    }
  }

  return {
    qty,
    exit,
    realizedPnl,
    commission,
    entryCommission,
    exitCommission,
    commissionAsset,
    funding,
    entryFills,
    fills: selected,
    firstFillAt: selected.length ? num(selected[0]!.time) : null,
    lastFillAt: selected.length ? num(selected[selected.length - 1]!.time) : null,
    complete
  };
}

/** Classify an externally closed position from its actual exit price. */
export function inferCloseReason(stored: StoredPlan, exit: number | null): string {
  if (!(exit && exit > 0)) return 'POSITION_CLOSED';
  const plan = stored.plan;
  const tolerance = 0.002;
  if (plan.side === 1) {
    if (exit <= plan.sl * (1 + tolerance)) return 'SL';
    if (exit >= plan.tp2 * (1 - tolerance)) return 'TP2';
    if (exit >= plan.tp1 * (1 - tolerance)) return 'TP1';
  } else {
    if (exit >= plan.sl * (1 - tolerance)) return 'SL';
    if (exit <= plan.tp2 * (1 + tolerance)) return 'TP2';
    if (exit <= plan.tp1 * (1 + tolerance)) return 'TP1';
  }
  return 'EXTERNAL_CLOSE';
}

/**
 * Append a complete `trade_closed` record. Works for monitor exits, manual
 * closes from the app and positions closed directly on Binance.
 */
export async function recordTradeClosed(input: RecordCloseInput): Promise<Record<string, unknown>> {
  const { stored } = input;
  const plan = stored.plan;
  if (!input.force && input.journal && typeof input.journal.list === 'function') {
    try {
      const prior = await input.journal.list({ kind: 'trade_closed', refId: stored.id, limit: 20 });
      const best = prior.find((entry) => Number(entry.payload.recordVersion ?? 0) >= 2) ?? prior[0];
      if (best) return best.payload;
    } catch { /* fall through and write the record */ }
  }
  const openedAt = stored.enteredAt ?? stored.createdAt;
  const entry = stored.entryPrice ?? plan.entry;
  const fills = await readClosingFills(input.client, stored, input.attempts ?? 3);
  const closedAt = input.closedAt ?? fills?.lastFillAt ?? Date.now();
  const exit = fills?.exit ?? input.exitPrice ?? null;
  const reason = input.reason === 'AUTO' ? inferCloseReason(stored, exit) : input.reason;
  const stopDist = Math.abs(entry - plan.sl);
  const r = exit && stopDist > 0
    ? (plan.side === 1 ? exit - entry : entry - exit) / stopDist
    : 0;
  const tp1Hit = input.tp1Hit ?? (fills
    ? fills.fills.some((trade) => plan.side === 1 ? num(trade.price) >= plan.tp1 : num(trade.price) <= plan.tp1)
    : Boolean(exit && (plan.side === 1 ? exit >= plan.tp1 : exit <= plan.tp1)));
  const pnl = fills ? fills.realizedPnl : null;
  // `realizedPnl` is USDT for USDT-M. Commission can be paid in BNB when a fee
  // discount is on; keep the raw amount and only net it when it is USDT.
  const fees = fills ? fills.commission : null;
  const feeAsset = fills?.commissionAsset ?? null;
  const feesUsdt = fills ? (feeAsset && feeAsset !== 'USDT' ? null : fees) : null;
  const funding = fills ? fills.funding : null;
  const net = pnl !== null ? pnl - (feesUsdt ?? 0) + (funding ?? 0) : null;
  const entrySlippage = stored.entryPrice && plan.entry > 0
    ? (plan.side === 1 ? (stored.entryPrice / plan.entry - 1) : (plan.entry / stored.entryPrice - 1)) * 100
    : 0;
  const priceMovePct = exit && entry > 0
    ? (plan.side === 1 ? (exit / entry - 1) : (entry / exit - 1)) * 100
    : 0;
  const mapFill = (trade: UserTradeRow): Record<string, unknown> => ({
    id: trade.id,
    orderId: trade.orderId,
    side: trade.side,
    price: num(trade.price),
    qty: num(trade.qty),
    realizedPnl: num(trade.realizedPnl),
    commission: num(trade.commission),
    time: num(trade.time)
  });

  const payload: Record<string, unknown> = {
    ts: closedAt,
    symbol: plan.symbol,
    class: plan.assetClass ?? 'crypto',
    playbook: (plan.ruleset ?? []).join('+'),
    horizon: plan.bucket,
    planId: stored.id,
    side: plan.side === 1 ? 'LONG' : 'SHORT',
    tier: plan.tier,
    riskPct: plan.riskPct,
    entry,
    exit,
    qty: fills?.qty ?? plan.qty,
    sl: plan.sl,
    tp1: plan.tp1,
    tp2: plan.tp2,
    stopPct: plan.stopPct,
    r,
    rAt3h: stored.rAt3h,
    r_at_decision: input.rAtDecision ?? null,
    r_after_4h: null,
    ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
    tp1Hit,
    reason,
    source: input.source,
    priceBasis: input.priceBasis ?? (fills ? 'exchange' : 'mark'),
    openedAt,
    closedAt,
    holdMs: Math.max(0, closedAt - openedAt),
    pnlUsdt: pnl,
    feesUsdt,
    feesRaw: fees,
    feeAsset,
    entryFeesUsdt: fills ? (feeAsset && feeAsset !== 'USDT' ? null : fills.entryCommission) : null,
    exitFeesUsdt: fills ? (feeAsset && feeAsset !== 'USDT' ? null : fills.exitCommission) : null,
    fundingUsdt: funding,
    netPnlUsdt: net,
    entrySlippagePct: entrySlippage,
    priceMovePct,
    slippagePct: entrySlippage,
    atrPct: plan.atrPct ?? 0,
    // Stable export fields (analytics/CSV rely on these keys existing).
    event_type: null,
    classification: null,
    confirmations: 0,
    btc_state: null,
    news_id: null,
    action: 'EXIT',
    recordVersion: 2,
    fillCount: fills?.fills.length ?? 0,
    entryFillCount: fills?.entryFills.length ?? 0,
    firstFillAt: fills?.firstFillAt ?? null,
    lastFillAt: fills?.lastFillAt ?? null,
    entryFills: (fills?.entryFills ?? []).slice(0, 50).map(mapFill),
    fills: (fills?.fills ?? []).slice(0, 50).map(mapFill)
  };

  await input.journal?.append('trade_closed', payload, stored.id);
  return payload;
}
