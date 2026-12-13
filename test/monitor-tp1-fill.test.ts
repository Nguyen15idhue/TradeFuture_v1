import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRequest, AlgoRow, PositionRow, PrivateClient, UserTradeRow } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const SYMBOL = 'XLMUSDT';

/** LONG: entry 0.12280, SL 0.12146 (1R = 0.00134), TP1 0.12424, TP2 0.12563. */
const plan = (): TradePlan => ({
  symbol: SYMBOL,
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
  symbol: SYMBOL,
  positionAmt: '1000',
  entryPrice: '0.1228',
  markPrice: '0.1239',
  unRealizedProfit: '1',
  leverage: '5',
  marginType: 'isolated',
  liquidationPrice: '0.099'
});

let algoSeq = 1;

const algo = (clientAlgoId: string, orderType: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET', triggerPrice: number): AlgoRow => ({
  algoId: algoSeq++,
  symbol: SYMBOL,
  clientAlgoId,
  orderType,
  triggerPrice: String(triggerPrice),
  quantity: orderType === 'STOP_MARKET' ? '0' : '600',
  algoStatus: 'NEW',
  closePosition: orderType === 'STOP_MARKET'
} as AlgoRow);

const trade = (chronological: number, price: number, qty = 600): UserTradeRow => ({
  id: chronological,
  orderId: chronological,
  symbol: SYMBOL,
  side: 'SELL',
  price: String(price),
  qty: String(qty),
  quoteQty: '',
  realizedPnl: '0',
  commission: '0.01',
  commissionAsset: 'USDT',
  time: NOW + chronological,
  maker: false
});

const make = (initialAlgos: (planId: string) => AlgoRow[], trades: () => UserTradeRow[] = () => []) => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const algos = initialAlgos(created.id);
  const placed: AlgoRequest[] = [];
  const cancelled: number[] = [];
  const alerts: AlertInput[] = [];
  const journal = new Journal(null, () => NOW);
  let last = 0.1245;
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => algos,
    cancelAlgo: async (_symbol: string, algoId: number) => { cancelled.push(algoId); return {}; },
    placeAlgoOrder: async (request: AlgoRequest) => {
      placed.push(request);
      const row = algo(request.clientAlgoId ?? `algo-${algoSeq}`, request.type, request.triggerPrice);
      algos.push(row);
      return row;
    },
    getUserTrades: async () => trades(),
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal,
    now: () => NOW,
    price: async () => ({ last, closed15m: { closeTime: NOW, close: last } }),
    market: async () => ({ donchian20Low: 0.1240, donchian20High: 0.1300, atr1h: 0.0012 }),
    tickSize: async () => 0.00001
  });
  return {
    monitor, plans, created, algos, placed, cancelled, alerts, journal,
    setPrice: (value: number) => { last = value; }
  };
};

const idOf = (planId: string, suffix: string): string => `${planId}-${suffix}`.slice(0, 32);

const threeAlgos = (planId: string): AlgoRow[] => [
  algo(idOf(planId, 'sl'), 'STOP_MARKET', 0.12146),
  algo(idOf(planId, 'tp1'), 'TAKE_PROFIT_MARKET', 0.12424),
  algo(idOf(planId, 'tp2'), 'TAKE_PROFIT_MARKET', 0.12563)
];

test('TP1 touched but not filled does not move the stop to BE', async () => {
  // Price prints 0.1245 (TP1 is 0.12424) and the 15m closes above it, but the
  // TP1 order still rests and the exchange shows no fill.
  const real = make(threeAlgos, () => []);
  await real.monitor.tick();

  assert.equal(real.placed.length, 0, 'no BE/trail order may be placed on a touch');
  assert.equal(real.cancelled.length, 0, 'the risk SL must stay untouched');
  assert.equal(real.created.managedSl, undefined);
  assert.equal(real.created.beMoved, undefined);
  assert.equal(real.created.tp1Filled, undefined);
  assert.equal((await real.journal.list({ kind: 'sl_moved' })).length, 0);
  assert.equal(real.alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
});

test('TP1 confirmed by a fill arms BE and persists managedSl', async () => {
  const real = make((planId) => [
    algo(idOf(planId, 'sl'), 'STOP_MARKET', 0.12146),
    algo(idOf(planId, 'tp1'), 'TAKE_PROFIT_MARKET', 0.12424),
    algo(idOf(planId, 'tp2'), 'TAKE_PROFIT_MARKET', 0.12563)
  ], () => [trade(1, 0.1243)]);
  await real.monitor.tick();

  assert.ok(real.placed.length >= 1, 'a filled TP1 arms BE');
  assert.equal(real.created.tp1Filled, true);
  assert.equal(real.created.beMoved, true);
  assert.ok(Number(real.created.managedSl) > 0.1228, 'BE must sit at/above entry');
  assert.ok((await real.journal.list({ kind: 'sl_moved' })).length >= 1);
});

test('a vanished TP1 algo counts as filled and moves the stop to BE', async () => {
  // TP1 order is gone from openAlgos: the exchange executed it.
  const real = make((planId) => [
    algo(idOf(planId, 'sl'), 'STOP_MARKET', 0.12146),
    algo(idOf(planId, 'tp2'), 'TAKE_PROFIT_MARKET', 0.12563)
  ], () => [trade(1, 0.1243)]);
  await real.monitor.tick();

  assert.equal(real.created.tp1Filled, true);
  assert.equal(real.created.beMoved, true);
  // BE = entry + 0.2R (tight spread), rounded to the 1e-5 tick; at R >= 1 the
  // same tick may already trail it to the Donchian edge (0.1240 - 0.5*ATR).
  assert.ok(Math.abs(Number(real.placed[0]!.triggerPrice) - 0.12307) < 1e-9);
  assert.ok(Math.abs(Number(real.created.managedSl) - 0.1234) < 1e-9);
  assert.equal(real.alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
});

test('trail waits for R >= 1 after BE', async () => {
  const real = make((planId) => [
    algo(idOf(planId, 'sl'), 'STOP_MARKET', 0.12146),
    algo(idOf(planId, 'tp2'), 'TAKE_PROFIT_MARKET', 0.12563)
  ], () => [trade(1, 0.1243)]);

  // R = (0.1240 - 0.1228) / 0.00134 = 0.90: BE only, no trail.
  real.setPrice(0.1240);
  await real.monitor.tick();
  assert.ok(Math.abs(Number(real.created.managedSl) - 0.12307) < 1e-9);
  const afterBe = real.placed.length;

  // Trail would be an improvement (0.1240 - 0.5*ATR = 0.1234) but R is still < 1.
  real.setPrice(0.1235);
  await real.monitor.tick();
  assert.equal(real.placed.length, afterBe);
  assert.ok(Math.abs(Number(real.created.managedSl) - 0.12307) < 1e-9);

  // R = (0.1250 - 0.1228) / 0.00134 = 1.64: the trail may now lock profit.
  real.setPrice(0.1250);
  await real.monitor.tick();
  assert.equal(real.placed.length, afterBe + 1);
  assert.ok(Math.abs(Number(real.created.managedSl) - 0.1234) < 1e-9);
});
