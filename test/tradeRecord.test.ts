import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import { recordTradeClosed } from '../src/execution/tradeRecord.js';
import type { PrivateClient, UserTradeRow } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-11T15:00:00Z');

const plan = (overrides: Partial<TradePlan> = {}): TradePlan => ({
  symbol: 'BTCUSDT',
  side: -1,
  bucket: '8-24h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1,
  entry: 100,
  sl: 101,
  tp1: 99,
  tp2: 98,
  qty: 1,
  stopPct: 1,
  feeR: 0.1,
  riskPct: 0.5,
  riskUsdt: 24.27,
  notional: 100,
  margin: 20,
  timeStop: NOW + 10 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.02,
  horizonHours: 12,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0,
  ...overrides
});

const fill = (overrides: Partial<UserTradeRow> = {}): UserTradeRow => ({
  id: 1,
  orderId: 1,
  symbol: 'BTCUSDT',
  side: 'BUY',
  price: '101',
  qty: '1',
  quoteQty: '101',
  realizedPnl: '-1',
  commission: '0.05',
  commissionAsset: 'USDT',
  time: NOW + 1_000,
  maker: false,
  ...overrides
});

const setup = () => {
  const plans = new PlanStore(false, () => NOW);
  const stored = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(stored.id, 100);
  return stored;
};

test('recordTradeClosed stores fills, PnL, fees, funding and infers SL', async () => {
  const stored = setup();
  const journal = new Journal(null, () => NOW);
  const client = {
    getUserTrades: async () => [fill()],
    getIncome: async () => [{
      symbol: 'BTCUSDT',
      incomeType: 'FUNDING_FEE',
      income: '-0.02',
      asset: 'USDT',
      time: NOW + 500,
      info: '',
      tranId: 1,
      tradeId: ''
    }]
  } as unknown as PrivateClient;

  const payload = await recordTradeClosed({
    journal,
    client,
    stored,
    reason: 'AUTO',
    closedAt: NOW + 2_000,
    source: 'external'
  });

  assert.equal(payload.reason, 'SL');
  assert.equal(payload.exit, 101);
  assert.equal(payload.qty, 1);
  assert.equal(payload.r, -1);
  assert.equal(payload.pnlUsdt, -1);
  assert.equal(payload.feesUsdt, 0.05);
  assert.equal(payload.fundingUsdt, -0.02);
  assert.equal(payload.netPnlUsdt, -1.07);
  assert.equal(payload.source, 'external');
  assert.equal(payload.priceBasis, 'exchange');
  assert.equal(payload.fillCount, 1);
  assert.equal((payload.fills as unknown[]).length, 1);

  const entries = await journal.list({ kind: 'trade_closed' });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.refId, stored.id);
});

test('recordTradeClosed falls back to the mark price when fills are unavailable', async () => {
  const stored = setup();
  const journal = new Journal(null, () => NOW);
  const payload = await recordTradeClosed({
    journal,
    client: {} as PrivateClient,
    stored,
    reason: 'CLOSED_MANUAL',
    closedAt: NOW + 2_000,
    source: 'manual',
    exitPrice: 99.5,
    priceBasis: 'mark'
  });

  assert.equal(payload.reason, 'CLOSED_MANUAL');
  assert.equal(payload.exit, 99.5);
  assert.equal(payload.r, 0.5);
  assert.equal(payload.pnlUsdt, null);
  assert.equal(payload.feesUsdt, null);
  assert.equal(payload.priceBasis, 'mark');
  assert.equal(payload.source, 'manual');
});

test('recordTradeClosed includes the entry commission in total fees', async () => {
  const stored = setup();
  const journal = new Journal(null, () => NOW);
  const client = {
    getUserTrades: async () => [
      fill({ id: 10, side: 'SELL', price: '100', qty: '1', realizedPnl: '0', commission: '0.04', time: NOW + 100 }),
      fill({ id: 11, side: 'BUY', price: '99', qty: '1', realizedPnl: '1', commission: '0.05', time: NOW + 2_000 })
    ]
  } as unknown as PrivateClient;

  const payload = await recordTradeClosed({
    journal,
    client,
    stored,
    reason: 'AUTO',
    closedAt: NOW + 3_000,
    source: 'external'
  });

  assert.equal(payload.entryFeesUsdt, 0.04);
  assert.equal(payload.exitFeesUsdt, 0.05);
  assert.equal(payload.feesUsdt, 0.09);
  assert.equal(payload.netPnlUsdt, 0.91);
  assert.equal(payload.entryFillCount, 1);
});

test('recordTradeClosed caps fills at the plan quantity', async () => {
  const stored = setup();
  const journal = new Journal(null, () => NOW);
  const client = {
    getUserTrades: async () => [
      fill(),
      fill({ id: 2, qty: '5', price: '90', realizedPnl: '50', commission: '0.2', time: NOW + 2_000 })
    ]
  } as unknown as PrivateClient;

  const payload = await recordTradeClosed({
    journal,
    client,
    stored,
    reason: 'AUTO',
    closedAt: NOW + 3_000,
    source: 'external'
  });

  assert.equal(payload.qty, 1);
  assert.equal(payload.exit, 101);
  assert.equal(payload.pnlUsdt, -1);
});
