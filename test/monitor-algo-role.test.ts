import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor, nextSlAlgoId, roleOfAlgo } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRow, PositionRow, PrivateClient } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');

const plan = (): TradePlan => ({
  symbol: 'XLMUSDT',
  side: 1,
  bucket: '1-4h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1,
  entry: 0.1228,
  sl: 0.12146,
  tp1: 0.12424,
  tp2: 0.12563,
  qty: 1000,
  stopPct: 1.09,
  feeR: 0.07,
  riskPct: 0.5,
  riskUsdt: 24,
  notional: 122.8,
  margin: 24.5,
  timeStop: NOW + 4 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.01,
  horizonHours: 4,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0
});

const position = (): PositionRow => ({
  symbol: 'XLMUSDT',
  positionAmt: '1000',
  entryPrice: '0.1228',
  markPrice: '0.1239',
  unRealizedProfit: '1',
  leverage: '5',
  marginType: 'isolated',
  liquidationPrice: '0.099'
});

const algo = (clientAlgoId: string, orderType: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET', triggerPrice: string, opts: Partial<AlgoRow> = {}): AlgoRow => ({
  algoId: nextAlgoId++,
  symbol: 'XLMUSDT',
  clientAlgoId,
  orderType,
  triggerPrice,
  quantity: orderType === 'STOP_MARKET' ? '0' : '600',
  algoStatus: 'NEW',
  closePosition: orderType === 'STOP_MARKET',
  ...opts
} as AlgoRow);

let nextAlgoId = 1;

const setup = (algosFor: (planId: string) => AlgoRow[]) => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const algos = algosFor(created.id);
  const alerts: AlertInput[] = [];
  const cancelled: number[] = [];
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => algos,
    cancelAlgo: async (_symbol: string, algoId: number) => { cancelled.push(algoId); return {}; },
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    price: async () => ({ last: 0.1239, closed15m: { closeTime: NOW, close: 0.1239 } })
  });
  return { monitor, plans, created, alerts, cancelled };
};

const idOf = (createdId: string, suffix: string): string => `${createdId}-${suffix}`.slice(0, 32);

test('roleOfAlgo recognizes versioned SL and missing clientAlgoId fallbacks', () => {
  const p = plan();
  assert.equal(roleOfAlgo('pln_x', p, algo('pln_x-sl', 'STOP_MARKET', '0.12146')), 'sl');
  assert.equal(roleOfAlgo('pln_x', p, algo('pln_x-sl-v2', 'STOP_MARKET', '0.12313')), 'sl');
  assert.equal(roleOfAlgo('pln_x', p, algo('pln_x-tp1', 'TAKE_PROFIT_MARKET', '0.12424')), 'tp1');
  assert.equal(roleOfAlgo('pln_x', p, algo('pln_x-tp2', 'TAKE_PROFIT_MARKET', '0.12563')), 'tp2');
  assert.equal(roleOfAlgo('pln_x', p, algo('', 'STOP_MARKET', '0.12313')), 'sl');
  assert.equal(roleOfAlgo('pln_x', p, algo('', 'TAKE_PROFIT_MARKET', '0.12563')), 'tp2');
});

test('nextSlAlgoId increments the version instead of reusing -sl-v2', () => {
  assert.equal(nextSlAlgoId('pln_x', 'pln_x-sl'), 'pln_x-sl-v2');
  assert.equal(nextSlAlgoId('pln_x', 'pln_x-sl-v2'), 'pln_x-sl-v3');
  assert.equal(nextSlAlgoId('pln_x'), 'pln_x-sl-v2');
  assert.ok(nextSlAlgoId('pln_1234567890123456', 'pln_1234567890123456-sl-v9').length <= 32);
});

test('a versioned SL (-sl-v2) is healthy and does not raise SLTP_MISSING', async () => {
  const real = setup((planId) => [
    algo(idOf(planId, 'sl-v2'), 'STOP_MARKET', '0.12313'),
    algo(idOf(planId, 'tp2'), 'TAKE_PROFIT_MARKET', '0.12563')
  ]);
  await real.monitor.tick();
  assert.equal(real.alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
  assert.equal(real.created.status, 'ENTERED_LIVE');
});

test('duplicate SL algos are reduced to one and reported', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const slOld = algo(idOf(created.id, 'sl'), 'STOP_MARKET', '0.12146');
  const slNew = algo(idOf(created.id, 'sl-v2'), 'STOP_MARKET', '0.12313');
  const tp1 = algo(idOf(created.id, 'tp1'), 'TAKE_PROFIT_MARKET', '0.12424');
  const tp2 = algo(idOf(created.id, 'tp2'), 'TAKE_PROFIT_MARKET', '0.12563');
  const alerts: AlertInput[] = [];
  const cancelled: number[] = [];
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => [slOld, slNew, tp1, tp2],
    cancelAlgo: async (_symbol: string, algoId: number) => { cancelled.push(algoId); return {}; },
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    price: async () => ({ last: 0.1239, closed15m: { closeTime: NOW, close: 0.1239 } })
  });
  await monitor.tick();
  assert.ok(alerts.some((alert) => alert.kind === 'SL_DUPLICATE'));
  assert.equal(cancelled.length, 1);
  assert.equal(alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
  assert.equal(created.status, 'ENTERED_LIVE');
});

test('a truly missing SL still raises SLTP_MISSING', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const alerts: AlertInput[] = [];
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => [
      algo(idOf(created.id, 'tp1'), 'TAKE_PROFIT_MARKET', '0.12424'),
      algo(idOf(created.id, 'tp2'), 'TAKE_PROFIT_MARKET', '0.12563')
    ],
    cancelAlgo: async () => ({}),
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    price: async () => ({ last: 0.1239, closed15m: { closeTime: NOW, close: 0.1239 } })
  });
  // A single bad algo snapshot is not proof; two consecutive ticks are.
  await monitor.tick();
  assert.equal(alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
  await monitor.tick();
  const missing = alerts.find((alert) => alert.kind === 'SLTP_MISSING');
  assert.ok(missing);
  assert.deepEqual(missing!.payload?.missing, ['sl']);
  assert.equal(missing!.payload?.streak, 2);
});
