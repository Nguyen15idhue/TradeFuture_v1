import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, validPlan, NOW } from './helpers/pack.js';
import type { TradePlan } from '../src/rules/plan.js';
import type { PrivateClient, OrderRequest, AlgoRequest, OrderRow, AlgoRow, PositionRow } from '../src/exchange/private.js';
import { ExecutionService } from '../src/execution/executor.js';
import { validatePlanOrder } from '../src/execution/filters.js';
import { AlertBus } from '../src/alerts.js';
import { KillSwitch } from '../src/execution/killSwitch.js';
import { Monitor } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { Pool } from 'mysql2/promise';

const plan = (): TradePlan => validPlan(basePack()).plan!;
const filters = { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 };
const fakeDb = { execute: async () => [[]] } as unknown as Pool;

class FakeClient implements PrivateClient {
  placed = 0;
  closed = 0;
  cancelled = 0;
  orders: OrderRow[] = [];
  algos: AlgoRow[] = [];
  algoRequests: AlgoRequest[] = [];
  positions: PositionRow[] = [];
  marginAlreadySet = false;

  constructor(
    public fill: 'full' | 'partial' | 'zero' | 'fallback' = 'full',
    public failSl = false,
    public failTp = false,
    public failClose = false,
    public orphanOnly = false
  ) {}

  async getBalance() { return []; }
  async getPositions() { return this.positions; }
  async getOpenAlgos(symbol?: string) { return this.algos.filter((algo) => !symbol || algo.symbol === symbol); }
  async getOpenOrders() { return []; }
  async getOrder(_symbol: string, orderId: number) { return this.orders.find((order) => order.orderId === orderId) ?? this.orders[0]!; }
  async setLeverage() { return {}; }
  async setMarginType() {
    if (this.marginAlreadySet) throw new Error('BinanceApiError: No need to change margin type.');
    return {};
  }
  async placeOrder(request: OrderRequest): Promise<OrderRow> {
    this.placed += 1;
    const full = this.fill === 'full' || (this.fill === 'fallback' && this.placed >= 2) || (this.fill === 'partial' && this.placed >= 2);
    const qty = this.fill === 'partial' && this.placed === 1 ? request.quantity / 2 : full ? request.quantity : 0;
    const status = qty === request.quantity ? 'FILLED' : qty > 0 ? 'PARTIALLY_FILLED' : 'NEW';
    const order: OrderRow = {
      orderId: this.placed,
      symbol: request.symbol,
      status,
      executedQty: String(qty),
      avgPrice: String(qty > 0 ? (request.price ?? 100) : 0),
      origQty: String(request.quantity),
      side: request.side,
      type: request.type
    };
    this.orders.push(order);
    return order;
  }
  async placeAlgoOrder(request: AlgoRequest): Promise<AlgoRow> {
    if (this.failSl && request.type === 'STOP_MARKET') throw new Error('SL rejected');
    if (this.failTp && request.type === 'TAKE_PROFIT_MARKET') throw new Error('TP rejected');
    this.algoRequests.push(request);
    const algo: AlgoRow = {
      algoId: this.algoRequests.length,
      symbol: request.symbol,
      orderType: request.type,
      triggerPrice: String(request.triggerPrice),
      quantity: String(request.quantity ?? 0),
      algoStatus: 'NEW',
      clientAlgoId: request.clientAlgoId
    };
    if (!this.orphanOnly) this.algos.push(algo);
    return algo;
  }
  async cancelAlgo(_symbol: string, algoId: number) { this.cancelled += 1; this.algos = this.algos.filter((algo) => algo.algoId !== algoId); return {}; }
  async cancelOrder(_symbol: string, orderId: number) { this.cancelled += 1; const order = this.orders.find((row) => row.orderId === orderId); if (order) order.status = 'CANCELED'; return {}; }
  async closePosition() {
    if (this.failClose) throw new Error('close rejected');
    this.closed += 1;
    return {};
  }
  async closeSymbol() { this.closed += 1; return { closed: true, cancelledAlgos: 0, remainingAlgos: 0 }; }
}

test('market entry fills without limit polling', async () => {
  const client = new FakeClient();
  const service = new ExecutionService({
    client,
    alerts: new AlertBus(() => NOW, 0, fakeDb),
    journal: new Journal(null, () => NOW),
    marketEntry: true,
    sleep: async () => { throw new Error('market entry must not poll'); }
  });
  const result = await service.execute({ plan: plan(), planId: 'pln_market', filters, marketPrice: 100 });
  assert.equal(result.ok, true);
  assert.equal(client.placed, 1);
  assert.equal(client.orders[0]?.type, 'MARKET');
  assert.ok(client.algoRequests.some((request) => request.type === 'STOP_MARKET'));
});

test('executor treats "No need to change margin type" as success', async () => {
  const client = new FakeClient();
  client.marginAlreadySet = true;
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 0, fakeDb), journal: new Journal(null, () => NOW) });
  const result = await service.execute({ plan: plan(), planId: 'pln_margin', filters, marketPrice: 100 });
  assert.equal(result.ok, true, result.reasons.join('; '));
  assert.equal(client.placed, 1);
});

test('filter validation blocks bad qty/notional', () => {  const ok = validatePlanOrder(plan(), filters);
  assert.equal(ok.ok, true);
  const bad = { ...plan(), qty: 0.0001 };
  const result = validatePlanOrder(bad, filters);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'FILTER_INVALID');
});

test('executor full fill places SL + 2 TP and returns slippage', async () => {
  const client = new FakeClient('full');
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 5, sleep: async () => {} });
  const result = await service.execute({ plan: plan(), planId: 'pln_test', filters, marketPrice: 100 });
  assert.equal(result.ok, true);
  assert.equal(result.algos, 3);
  assert.equal(client.algoRequests.length, 3);
  assert.ok(result.slippagePct >= 0);
});

test('partial fill cancels remainder and sizes SL/TP by filled qty', async () => {
  const client = new FakeClient('partial');
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 2, sleep: async () => {} });
  const target = plan();
  const result = await service.execute({ plan: target, planId: 'pln_partial', filters, marketPrice: 100 });
  assert.equal(result.ok, true);
  assert.ok(result.filledQty < target.qty);
  const tpQty = client.algoRequests.filter((req) => req.type === 'TAKE_PROFIT_MARKET').reduce((sum, req) => sum + (req.quantity ?? 0), 0);
  assert.ok(Math.abs(tpQty - result.filledQty) <= filters.stepSize + 1e-9);
});

test('SL failure triggers fail-safe close', async () => {
  const client = new FakeClient('full', true);
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 2, sleep: async () => {} });
  const result = await service.execute({ plan: plan(), planId: 'pln_sl', filters, marketPrice: 100 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SL_REJECTED');
  assert.equal(client.closed, 1);
});

test('zero fill falls back to marketable limit', async () => {
  const client = new FakeClient('fallback');
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 2, sleep: async () => {} });
  const result = await service.execute({ plan: plan(), planId: 'pln_fb', filters, marketPrice: 100 });
  assert.equal(result.ok, true);
  assert.equal(client.placed, 2);
});

test('orphan algos cannot mask a missing SL/TP', async () => {
  const client = new FakeClient('full', false, false, false, true);
  client.algos = [1, 2, 3].map((algoId) => ({
    algoId, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0', quantity: '0',
    algoStatus: 'NEW', clientAlgoId: `orphan-${algoId}`
  }));
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 2, sleep: async () => {} });
  const result = await service.execute({ plan: plan(), planId: 'pln_orphan', filters, marketPrice: 100 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SLTP_MISSING');
  assert.equal(client.closed, 1);
});

test('fail-safe close keeps SL/TP when the close itself fails', async () => {
  const client = new FakeClient('full', true, false, true);
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 2, sleep: async () => {} });
  const result = await service.execute({ plan: plan(), planId: 'pln_closefail', filters, marketPrice: 100 });
  assert.equal(result.ok, false);
  assert.equal(client.closed, 0);
  assert.equal(client.cancelled, 0);
});

test('filter validation enforces maxQty', () => {
  const result = validatePlanOrder(plan(), { ...filters, maxQty: 0.001 });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => reason.includes('maxQty')));
});

const livePlan = (store: PlanStore, target: TradePlan): string => {
  const stored = store.create(target, 10 * 60_000, true);
  store.markLive(stored.id, target.entry);
  return stored.id;
};

const position = (entry: number, mark: number): PositionRow => ({
  symbol: 'BTCUSDT', positionAmt: String(plan().qty), entryPrice: String(entry), markPrice: String(mark),
  unRealizedProfit: '0', leverage: '5', marginType: 'isolated', liquidationPrice: '0'
});

test('monitor closes at time stop and removes algos', async () => {
  let now = NOW;
  const store = new PlanStore(false, () => now);
  const target = { ...plan(), timeStop: NOW - 1 };
  const id = livePlan(store, target);
  const client = new FakeClient('full');
  client.positions = [position(target.entry, target.entry)];
  client.algos = [
    { algoId: 1, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW', clientAlgoId: `${id}-sl`.slice(0, 32) },
    { algoId: 2, symbol: 'BTCUSDT', orderType: 'TAKE_PROFIT_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW', clientAlgoId: `${id}-tp1`.slice(0, 32) },
    { algoId: 3, symbol: 'BTCUSDT', orderType: 'TAKE_PROFIT_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW', clientAlgoId: `${id}-tp2`.slice(0, 32) },
    { algoId: 4, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW', clientAlgoId: 'orphan-no-plan' }
  ];
  const alerts = new AlertBus(() => now, 5000, fakeDb);
  const monitor = new Monitor({ client, plans: store, alerts, killSwitch: new KillSwitch(), now: () => now });
  const result = await monitor.tick();
  assert.ok(result.actions.some((action) => action.startsWith('TIME_STOP')));
  assert.equal(store.get(id)?.status, 'CANCELLED');
  assert.equal(client.closed, 1);
  assert.equal(client.cancelled, 4);
  assert.equal(client.algos.length, 0);
});

test('monitor keeps position and SL/TP alive when close fails', async () => {
  let now = NOW;
  const store = new PlanStore(false, () => now);
  const target = { ...plan(), timeStop: NOW - 1 };
  const id = livePlan(store, target);
  const client = new FakeClient('full', false, false, true);
  client.positions = [position(target.entry, target.entry)];
  const alerts = new AlertBus(() => now, 5000, fakeDb);
  const monitor = new Monitor({ client, plans: store, alerts, killSwitch: new KillSwitch(), now: () => now });
  await monitor.tick();
  assert.equal(store.get(id)?.status, 'ENTERED_LIVE');
  assert.equal(client.cancelled, 0);
});

test('monitor journals real TP1 hit and asset class on close', async () => {
  let now = NOW;
  const store = new PlanStore(false, () => now);
  const target = { ...plan(), timeStop: NOW - 1, assetClass: 'tradfi' as const };
  const id = livePlan(store, target);
  const client = new FakeClient('full');
  client.positions = [position(target.entry, target.tp1 + 1)];
  // TP1 is a real fill, not a printed price: the record must show that.
  (client as unknown as { getUserTrades: () => Promise<unknown[]> }).getUserTrades = async () => [
    {
      id: 1, orderId: 1, symbol: 'BTCUSDT', side: 'SELL', price: String(target.tp1), qty: '0.5',
      quoteQty: '', realizedPnl: '0.5', commission: '0.01', commissionAsset: 'USDT', time: NOW, maker: false
    }
  ];
  const journal = new Journal(null, () => now);
  const monitor = new Monitor({
    client, plans: store, alerts: new AlertBus(() => now, 5000, fakeDb),
    killSwitch: new KillSwitch(), now: () => now, journal,
    price: async () => ({ last: target.tp1 + 1, closed15m: { closeTime: NOW, close: target.tp1 + 1 } })
  });
  await monitor.tick();
  const closed = (await journal.list({ kind: 'trade_closed' }))[0];
  assert.ok(closed);
  assert.equal(closed.payload.tp1Hit, true);
  assert.equal(closed.payload.class, 'tradfi');
  assert.equal(store.get(id)?.status, 'CANCELLED');
});

test('monitor 3h checkpoint closes a losing position', async () => {
  let now = NOW;
  const store = new PlanStore(false, () => now);
  const id = livePlan(store, plan());
  now += 4 * 3_600_000;
  const client = new FakeClient('full');
  client.positions = [position(100, 99)];
  const alerts = new AlertBus(() => now, 5000, fakeDb);
  const monitor = new Monitor({
    client, plans: store, alerts, killSwitch: new KillSwitch(), now: () => now,
    price: async () => ({ last: 99, closed15m: { closeTime: NOW, close: 99 } })
  });
  const result = await monitor.tick();
  assert.ok(result.actions.some((action) => action.startsWith('CHECKPOINT_3H')));
  assert.equal(store.get(id)?.status, 'CANCELLED');
});

test('monitor cancels orphan algos and keeps protection when kill switch is on', async () => {
  const store = new PlanStore(false, () => NOW);
  const client = new FakeClient('full');
  client.algos = [{ algoId: 9, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW' }];
  const alerts = new AlertBus(() => NOW, 0, fakeDb);
  const seen: string[] = [];
  alerts.subscribe((alert) => seen.push(alert.kind));
  const monitor = new Monitor({ client, plans: store, alerts, killSwitch: new KillSwitch(), now: () => NOW });
  const result = await monitor.tick();
  assert.ok(result.actions.includes('ORPHAN_ALGO BTCUSDT'));
  assert.equal(client.cancelled, 1);

  const kill = new KillSwitch();
  kill.enable(true);
  // Put a fresh orphan back: the first tick already cancelled the original one.
  client.algos = [{ algoId: 10, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0', quantity: '0', algoStatus: 'NEW' }];
  const protectedTick = await new Monitor({ client, plans: store, alerts, killSwitch: kill, now: () => NOW }).tick();
  assert.equal(protectedTick.mode, 'protection_only');
  assert.equal(protectedTick.skipped, false);
  assert.ok(protectedTick.actions.includes('ORPHAN_ALGO BTCUSDT'));
  assert.ok(seen.includes('ORPHAN_ALGO'));
  // protection_only is read-only: the orphan is reported, not cancelled.
  assert.equal(client.cancelled, 1);
});

test('C-01: kill switch keeps SL/TP checks but never time-stops or checkpoints', async () => {
  const store = new PlanStore(false, () => NOW);
  const target = { ...plan(), timeStop: NOW - 1 };
  const id = livePlan(store, target);
  const client = new FakeClient('full');
  client.positions = [position(target.entry, target.entry)];
  client.algos = []; // no SL/TP â†’ must alert even with kill switch on
  const alerts = new AlertBus(() => NOW, 0, fakeDb);
  const seen: string[] = [];
  alerts.subscribe((alert) => seen.push(alert.kind));
  const kill = new KillSwitch();
  kill.enable(true);

  const monitor = new Monitor({ client, plans: store, alerts, killSwitch: kill, now: () => NOW });
  // Two consecutive ticks: one partial algo snapshot must not raise a critical.
  const result = await monitor.tick();
  await monitor.tick();
  assert.equal(result.mode, 'protection_only');
  assert.ok(seen.includes('SLTP_MISSING'));
  assert.equal(result.actions.some((action) => action.startsWith('TIME_STOP')), false);
  assert.equal(result.actions.some((action) => action.startsWith('CHECKPOINT_3H')), false);
  assert.equal(store.get(id)?.status, 'ENTERED_LIVE');
  assert.equal(client.closed, 0);
});

test('alert bus dedupes the same kind+symbol', async () => {
  const alerts = new AlertBus(() => NOW, 5000, fakeDb);
  const first = await alerts.raise({ severity: 'warn', kind: 'TEST', symbol: 'BTCUSDT', message: 'x' });
  const second = await alerts.raise({ severity: 'warn', kind: 'TEST', symbol: 'BTCUSDT', message: 'x' });
  assert.notEqual(first.id, 'deduped');
  assert.equal(second.id, 'deduped');
});

test('entry fill is reconciled from userTrades and SL/TP shift with it', async () => {
  const client = new FakeClient();
  (client as unknown as { getUserTrades: () => Promise<unknown[]> }).getUserTrades = async () => [
    { orderId: 1, side: 'BUY', price: '101', qty: '1', time: NOW, realizedPnl: '0', commission: '0' }
  ];
  const service = new ExecutionService({
    client,
    alerts: new AlertBus(() => NOW, 0, fakeDb),
    journal: new Journal(null, () => NOW),
    marketEntry: true,
    now: () => NOW
  });
  const p = {
    ...plan(),
    symbol: 'BTCUSDT',
    side: 1 as const,
    entry: 100,
    sl: 99,
    tp1: 101,
    tp2: 102,
    qty: 1,
    stopPct: 1,
    feeR: 0.08
  };
  const result = await service.execute({ plan: p, planId: 'pln_fill', filters, marketPrice: 101 });
  assert.equal(result.ok, true);
  assert.ok(Math.abs(result.avgPrice - 101) < 1e-9);
  assert.equal(p.entry, 101);
  assert.equal(p.sl, 100);
  assert.equal(p.tp1, 102);
  assert.equal(p.tp2, 103);
  assert.deepEqual(client.algoRequests.map((algo) => algo.triggerPrice), [100, 102, 103]);
});

