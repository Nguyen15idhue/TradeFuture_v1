import test from 'node:test';
import assert from 'node:assert/strict';
import { inferCloseReason, recordTradeClosed } from '../src/execution/tradeRecord.js';
import type { StoredPlan } from '../src/commands/planStore.js';
import type { TradePlan } from '../src/rules/plan.js';
import type { PrivateClient, UserTradeRow } from '../src/exchange/private.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');

/** LINKUSDT 2026-12-13: SHORT 7.2050, SL 7.2945, TP1 7.15, closed 7.1674. */
const linkPlan = (): TradePlan => ({
  symbol: 'LINKUSDT',
  side: -1,
  bucket: '4-8h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1,
  entry: 7.205,
  sl: 7.2945,
  tp1: 7.15,
  tp2: 7.026,
  qty: 134.86,
  stopPct: 1.24,
  feeR: 0.081,
  riskPct: 0.65,
  riskUsdt: 12.07,
  notional: 971.66,
  margin: 194,
  timeStop: NOW + 8 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.01,
  horizonHours: 8,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0
});

const longPlan = (): TradePlan => ({
  ...linkPlan(),
  symbol: 'ENAUSDT',
  side: 1,
  entry: 100,
  sl: 98,
  tp1: 102,
  tp2: 104,
  qty: 10
});

const stored = (plan: TradePlan = linkPlan(), over: Partial<StoredPlan> = {}): StoredPlan => ({
  id: `pln_${plan.symbol.toLowerCase()}`,
  plan,
  createdAt: NOW,
  expiresAt: NOW + 300_000,
  status: 'ENTERED_LIVE',
  approved: true,
  rAt3h: null,
  enteredAt: NOW,
  entryPrice: plan.entry,
  ...over
});

test('a close at the trailed SL is TRAIL_SL, not EXTERNAL_CLOSE', () => {
  // The 0.42R exit: 7.2050 - 0.42 * 0.0895 = 7.1674, exactly the trail trigger.
  const plan = linkPlan();
  assert.equal(inferCloseReason(stored(plan), 7.1674), 'EXTERNAL_CLOSE');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.1674), 'TRAIL_SL');
  // A stop at entry (BE with no spread buffer) is a trail lock too.
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.205 }), 7.205), 'TRAIL_SL');
});

test('the original risk SL still reports SL, even after a BE/trail move', () => {
  const plan = linkPlan();
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.2945), 'SL');
  // A stop loosened beyond the plan risk is not an improvement: still SL.
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.31 }), 7.31), 'SL');
});

test('nearest level wins: a trailed stop near TP1 is not reported as TP1', () => {
  const plan = linkPlan();
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.15), 'TP1');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.026), 'TP2');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.16 }), 7.161), 'TRAIL_SL');
  // Slippage past the stop is still that stop, but a price 1% past it is not.
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.18), 'TRAIL_SL');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 7.1674 }), 7.3), 'SL');
  assert.equal(inferCloseReason(stored(longPlan(), { managedSl: 100.4 }), 90), 'EXTERNAL_CLOSE');
});

test('long side mirrors: BE above entry is TRAIL_SL, TP levels still classify', () => {
  const plan = longPlan();
  assert.equal(inferCloseReason(stored(plan, { managedSl: 100.4 }), 100.4), 'TRAIL_SL');
  assert.equal(inferCloseReason(stored(plan), 98), 'SL');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 100.4 }), 102), 'TP1');
  assert.equal(inferCloseReason(stored(plan, { managedSl: 100.4 }), 104.2), 'TP2');
  assert.equal(inferCloseReason(stored(plan), null), 'POSITION_CLOSED');
});

const fill = (over: Partial<UserTradeRow>): UserTradeRow => ({
  id: 1,
  orderId: 1,
  symbol: 'LINKUSDT',
  side: 'BUY',
  price: '7.15',
  qty: '67.43',
  quoteQty: '',
  realizedPnl: '0',
  commission: '0.1',
  commissionAsset: 'USDT',
  time: NOW + 1000,
  maker: false,
  ...over
});

const closedRecord = async (trades: UserTradeRow[], storedPlan: StoredPlan) => {
  let payload: Record<string, unknown> = {};
  const client = {
    getUserTrades: async () => trades,
    getIncome: async () => []
  } as unknown as PrivateClient;
  const journal = {
    append: async (_kind: string, body: Record<string, unknown>) => {
      payload = body;
      return { id: 1, ts: NOW, env: 'demo', kind: 'trade_closed', payload: body };
    },
    list: async () => []
  };
  await recordTradeClosed({ journal: journal as never, client, stored: storedPlan, reason: 'AUTO', source: 'external', closedAt: NOW + 7_200_000 });
  return payload;
};

const entryFill = (): UserTradeRow => fill({
  id: 10,
  orderId: 90,
  side: 'SELL',
  price: '7.205',
  qty: '134.86',
  realizedPnl: '0',
  commission: '0.24',
  time: NOW - 500
});

test('recordTradeClosed keeps the audit trail of the move and the TP1 fill', async () => {
  const plan = linkPlan();
  const payload = await closedRecord([
    entryFill(),
    fill({ id: 11, orderId: 91, price: '7.15', qty: '67.43', realizedPnl: '3.7087', commission: '0.1', time: NOW + 3_600_000 }),
    fill({ id: 12, orderId: 92, price: '7.1814', qty: '67.43', realizedPnl: '1.5913', commission: '0.1', time: NOW + 7_000_000 })
  ], stored(plan, { managedSl: 7.1814, beMoved: true, tp1Filled: true }));

  assert.equal(payload.reason, 'TP1_TRAIL');
  assert.equal(payload.tp1Hit, true);
  assert.ok(Math.abs(Number(payload.tp1FillQty) - 67.43) < 1e-9);
  assert.equal(payload.slAtClose, 7.1814);
  assert.equal(payload.slOriginal, 7.2945);
  assert.equal(payload.beMoved, true);
  assert.equal(payload.tp1Filled, true);
  assert.equal(payload.closedBy, 'algo');
  // netR is fee-aware: the price R above it flatters the win.
  assert.ok(Number(payload.netR) < Number(payload.r));
});

test('a single trail fill with no TP1 fill is TRAIL_SL with tp1Hit false', async () => {
  const plan = linkPlan();
  const payload = await closedRecord([
    entryFill(),
    fill({ id: 13, orderId: 93, price: '7.1674', qty: '134.86', realizedPnl: '5.0707', commission: '0.68', time: NOW + 4_000_000 })
  ], stored(plan, { managedSl: 7.1674, beMoved: true, tp1Filled: false }));

  assert.equal(payload.reason, 'TRAIL_SL');
  assert.equal(payload.tp1Hit, false);
  assert.equal(payload.tp1FillQty, 0);
  assert.equal(payload.slAtClose, 7.1674);
});
