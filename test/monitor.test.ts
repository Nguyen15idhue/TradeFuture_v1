import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor, isTp1Hit, liquidationDistanceAtr, rFromPrice, type MonitorPrice } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRow, PositionRow, PrivateClient } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');

const plan = (overrides: Partial<TradePlan> = {}): TradePlan => ({
  symbol: 'BTCUSDT',
  side: 1,
  bucket: '4-8h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1,
  entry: 100,
  sl: 99,
  tp1: 101,
  tp2: 102,
  qty: 1,
  stopPct: 1,
  feeR: 0.1,
  riskPct: 1,
  riskUsdt: 48.55,
  notional: 100,
  margin: 20,
  timeStop: NOW + 10 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.02,
  horizonHours: 8,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0,
  ...overrides
});

const position = (overrides: Partial<PositionRow> = {}): PositionRow => ({
  symbol: 'BTCUSDT',
  positionAmt: '1',
  entryPrice: '100',
  markPrice: '100',
  unRealizedProfit: '0',
  leverage: '5',
  marginType: 'isolated',
  liquidationPrice: '99.5',
  ...overrides
});

const algosFor = (planId: string): AlgoRow[] => ['sl', 'tp1', 'tp2'].map((suffix, index) => ({
  algoId: index + 1,
  symbol: 'BTCUSDT',
  orderType: suffix === 'sl' ? 'STOP_MARKET' : 'TAKE_PROFIT_MARKET',
  triggerPrice: '0',
  quantity: '1',
  algoStatus: 'NEW',
  clientAlgoId: `${planId}-${suffix}`.slice(0, 32)
}));

const setup = (options: {
  price?: MonitorPrice | null | (() => MonitorPrice | null);
  position?: Partial<PositionRow>;
  plan?: Partial<TradePlan>;
  enteredAt?: number;
  now?: number | (() => number);
} = {}) => {
  const nowFn = typeof options.now === 'function' ? options.now : () => options.now ?? NOW;
  const now = nowFn();
  const plans = new PlanStore(false, () => options.enteredAt ?? NOW);
  const created = plans.create(plan(options.plan), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  if (options.enteredAt !== undefined) created.enteredAt = options.enteredAt;

  const alerts: AlertInput[] = [];
  const acked: Array<{ kind: string; symbol?: string }> = [];
  const alertBus = {
    raise: async (input: AlertInput) => {
      alerts.push(input);
      return { ...input, id: 'a', ts: nowFn() };
    },
    ack: async (kind: string, symbol?: string) => {
      acked.push({ kind, symbol });
      return 1;
    }
  } as unknown as AlertBus;
  const killSwitch = { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch;
  const journal = new Journal(null, nowFn);

  const client = {
    getPositions: async () => [position(options.position)],
    getOpenAlgos: async () => algosFor(created.id),
    closePosition: async () => ({}),
    cancelAlgo: async () => ({})
  } as unknown as PrivateClient;

  const monitor = new Monitor({
    client,
    plans,
    alerts: alertBus,
    killSwitch,
    journal,
    now: nowFn,
    price: async () => {
      const value = typeof options.price === 'function' ? options.price() : options.price;
      return value ?? { last: 100, closed15m: { closeTime: NOW, close: 100 } };
    }
  });

  return { monitor, plans, created, alerts, acked, journal, now };
};

test('D-02: failed SL verification cancels the new algo before restoring the old one', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  // TP1 already gone from openAlgos: the exchange filled it, so BE may arm.
  const algos = algosFor(created.id)
    .filter((algo) => !algo.clientAlgoId?.endsWith('-tp1'))
    .map((algo) => algo.clientAlgoId?.endsWith('-sl') ? { ...algo, triggerPrice: '99' } : algo);
  const alerts: AlertInput[] = [];
  const cancelled: number[] = [];
  const placed: Array<{ triggerPrice: number; clientAlgoId?: string }> = [];
  let verifyCalls = 0;
  const newAlgoId = 99;
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => {
      verifyCalls += 1;
      // First read: the original three algos. Verification read: empty, so
      // moveSl must treat the new stop as unverified.
      return verifyCalls === 1 ? algos : [];
    },
    placeAlgoOrder: async (request: { triggerPrice: number; clientAlgoId?: string }) => {
      placed.push(request);
      return { ...algos[0]!, algoId: newAlgoId, clientAlgoId: request.clientAlgoId };
    },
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
    tickSize: async () => 0.01,
    price: async () => ({ last: 102, closed15m: { closeTime: NOW, close: 102 } })
  });

  await monitor.tick();

  assert.equal(placed.length, 2, 'new stop + restored old stop');
  assert.ok(cancelled.includes(newAlgoId), 'unverified new stop must be cancelled');
  assert.ok(cancelled.includes(1), 'original SL algo must be cancelled before the move');
  assert.equal(placed[1]?.triggerPrice, 99, 'old SL restored');
  assert.ok(alerts.some((alert) => alert.kind === 'SL_MOVE_FAILED'));
  assert.equal(created.managedSl, undefined, 'managed SL must not advance on failure');
});

test('orphan cleanup: a missing position cancels the plan and its algos', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const cancelled: number[] = [];
  const alerts: AlertInput[] = [];
  const client = {
    getPositions: async () => [],
    getOpenAlgos: async () => algosFor(created.id),
    cancelAlgo: async (_symbol: string, algoId: number) => { cancelled.push(algoId); return {}; },
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW + 2 * 3_600_000
  });

  const result = await monitor.tick();

  assert.equal(created.status, 'CANCELLED');
  assert.equal(created.result, 'POSITION_CLOSED');
  assert.equal(cancelled.length, 3, 'all leftover algos are cancelled');
  assert.ok(result.actions.includes('POSITION_CLOSED BTCUSDT'));
  assert.ok(alerts.some((alert) => alert.kind === 'POSITION_CLOSED'));
  assert.equal(alerts.some((alert) => alert.kind === 'POSITION_MISSING'), false);
});

test('orphan cleanup: a fresh entry gets a grace period before reconciliation', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  const client = {
    getPositions: async () => [],
    getOpenAlgos: async () => algosFor(created.id),
    cancelAlgo: async () => ({}),
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => ({ ...input, id: 'a', ts: NOW }) } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    now: () => NOW + 30_000
  });

  await monitor.tick();

  assert.equal(created.status, 'ENTERED_LIVE');
});

test('TP1 fill: expected protection is SL + TP2, so 2/3 is healthy', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan({ side: -1, entry: 100, sl: 101, tp1: 99, tp2: 98 }), 60 * 60_000, true);
  plans.markLive(created.id, 100);
  const alerts: AlertInput[] = [];
  const client = {
    getPositions: async () => [position({ positionAmt: '-1', entryPrice: '100', markPrice: '98.9', liquidationPrice: '110' })],
    getOpenAlgos: async () => algosFor(created.id).filter((algo) => !algo.clientAlgoId?.endsWith('-tp1')),
    cancelAlgo: async () => ({}),
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: {
      raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; },
      ack: async () => 1
    } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW + 3_600_000,
    price: async () => ({ last: 98.9, closed15m: { closeTime: NOW, close: 98.9 } })
  });

  const result = await monitor.tick();

  assert.equal(alerts.some((alert) => alert.kind === 'SLTP_MISSING'), false);
  assert.equal(result.actions.some((action) => action.startsWith('SLTP_MISSING')), false);
  assert.equal(created.status, 'ENTERED_LIVE');
});

test('A-03: R is computed from last, not mark', () => {
  const p = plan();
  assert.equal(rFromPrice(p, 100.5), 0.5);
  assert.equal(rFromPrice(p, 99.5), -0.5);
  assert.equal(rFromPrice(p, 100), 0);
});

test('A-03: mark above TP1 does not count when last is below', () => {
  const p = plan();
  assert.equal(isTp1Hit(p, 100.8, { close: 100.8 }), false);
  assert.equal(isTp1Hit(p, 101.2, { close: 101.2 }), true);
  assert.equal(isTp1Hit(p, 101.2, null), false);
});

test('A-03: short side mirrors the TP1 rule', () => {
  const p = plan({ side: -1, entry: 100, sl: 101, tp1: 99, tp2: 98 });
  assert.equal(isTp1Hit(p, 98.9, { close: 98.9 }), true);
  assert.equal(isTp1Hit(p, 99.2, { close: 99.2 }), false);
});

test('A-03: liquidation distance is measured in ATR1h', () => {
  assert.ok(Math.abs(liquidationDistanceAtr(100, 99.6, 1) - 0.4) < 1e-9);
  assert.ok(liquidationDistanceAtr(100, 99.4, 1) >= 0.5);
});

test('A-03: checkpoint uses last R even when mark shows a profit', async () => {
  const { monitor, alerts, journal, now } = setup({
    now: NOW + 4 * 3_600_000,
    enteredAt: NOW,
    plan: { timeStop: NOW + 10 * 3_600_000 },
    position: { markPrice: '100.5', liquidationPrice: '90' },
    price: { last: 99.4, closed15m: { closeTime: NOW, close: 99.4 } }
  });
  const result = await monitor.tick();
  assert.ok(result.actions.some((action) => action.startsWith('CHECKPOINT_3H')));
  assert.ok(alerts.some((alert) => alert.kind === 'CHECKPOINT_3H'));
  const closed = await journal.list({ kind: 'trade_closed' });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.payload.priceBasis, 'last');
  assert.equal(closed[0]?.payload.exit, 99.4);
  assert.ok(Math.abs(Number(closed[0]?.payload.r) + 0.6) < 1e-9);
  assert.equal(now, NOW + 4 * 3_600_000);
});

test('A-03: mark near liquidation raises LIQUIDATION_NEAR; 0.6 ATR does not', async () => {
  const near = setup({ position: { markPrice: '100', liquidationPrice: '99.6' } });
  await near.monitor.tick();
  assert.ok(near.alerts.some((alert) => alert.kind === 'LIQUIDATION_NEAR'));

  const far = setup({ position: { markPrice: '100', liquidationPrice: '99.4' } });
  await far.monitor.tick();
  assert.equal(far.alerts.some((alert) => alert.kind === 'LIQUIDATION_NEAR'), false);
});

test('A-03: time-stop journal records priceBasis and last exit', async () => {
  const { monitor, journal } = setup({
    now: NOW + 2 * 3_600_000,
    plan: { timeStop: NOW + 3_600_000 },
    price: { last: 100.7, closed15m: { closeTime: NOW, close: 100.7 } }
  });
  await monitor.tick();
  const closed = await journal.list({ kind: 'trade_closed' });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.payload.reason, 'TIME_STOP');
  assert.equal(closed[0]?.payload.priceBasis, 'last');
  assert.equal(closed[0]?.payload.exit, 100.7);
  assert.ok(Math.abs(Number(closed[0]?.payload.r) - 0.7) < 1e-9);
});

test('A-04: rAt3h is recorded once and later losing ticks do not overwrite it', async () => {
  let now = NOW + 4 * 3_600_000;
  let last = 100.5;
  const { monitor, created } = setup({
    now: () => now,
    enteredAt: NOW,
    position: { markPrice: '99', liquidationPrice: '90' },
    price: () => ({ last, closed15m: { closeTime: now - 60_000, close: last } })
  });

  await monitor.tick();
  assert.equal(created.rAt3h, 0.5);
  assert.equal(created.status, 'ENTERED_LIVE');

  now += 3_600_000;
  last = 98;
  await monitor.tick();
  assert.equal(created.rAt3h, 0.5);
  assert.equal(created.status, 'ENTERED_LIVE');
});

test('A-04: a hard-R checkpoint closes the position and journals r_at_decision', async () => {
  const { monitor, created, journal } = setup({
    now: NOW + 4 * 3_600_000,
    enteredAt: NOW,
    position: { markPrice: '100.5', liquidationPrice: '90' },
    price: { last: 99.4, closed15m: { closeTime: NOW, close: 99.4 } }
  });
  await monitor.tick();
  assert.ok(Math.abs(Number(created.rAt3h) + 0.6) < 1e-9);
  assert.equal(created.status, 'CANCELLED');
  const closed = await journal.list({ kind: 'trade_closed' });
  assert.equal(closed.length, 1);
  assert.ok(Math.abs(Number(closed[0]?.payload.r_at_decision) + 0.6) < 1e-9);
  assert.equal(closed[0]?.payload.action, 'EXIT');
});

test('A-04: a 24h plan checkpoints at 6h, not 3h', async () => {
  let now = NOW;
  const { monitor, created, journal } = setup({
    now: () => now,
    enteredAt: NOW,
    plan: { horizonHours: 24, timeStop: NOW + 30 * 3_600_000 },
    position: { markPrice: '99', liquidationPrice: '90' },
    price: () => ({ last: 99.4, closed15m: { closeTime: now, close: 99.4 } })
  });

  now = NOW + 3 * 3_600_000 + 1;
  await monitor.tick();
  assert.equal(created.status, 'ENTERED_LIVE', '3h is before the 6h checkpoint');

  now = NOW + 6 * 3_600_000 + 1;
  await monitor.tick();
  assert.equal(created.status, 'CANCELLED');
  const closed = await journal.list({ kind: 'trade_closed' });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.payload.reason, 'CHECKPOINT_6H');
});

test('A-04: trade_closed export includes the new fields', async () => {
  const { monitor, journal } = setup({
    now: NOW + 4 * 3_600_000,
    enteredAt: NOW,
    price: { last: 99.4, closed15m: { closeTime: NOW, close: 99.4 } }
  });
  await monitor.tick();
  const closed = await journal.list({ kind: 'trade_closed' });
  const json = journal.exportJson(closed);
  for (const key of ['event_type', 'classification', 'confirmations', 'r_at_decision', 'r_after_4h', 'btc_state', 'news_id', 'action', 'priceBasis', 'slippagePct']) {
    assert.ok(json.includes(`"${key}"`), key);
  }
  assert.ok(journal.exportCsv(closed).includes('r_at_decision'));
});

test('A-06: a managed position clears its stale ORPHAN_POSITION alert once', async () => {
  const { monitor, acked } = setup({
    price: { last: 100, closed15m: { closeTime: NOW, close: 100 } }
  });
  await monitor.tick();
  await monitor.tick();
  const orphanAcks = acked.filter((entry) => entry.kind === 'ORPHAN_POSITION');
  assert.deepEqual(orphanAcks, [{ kind: 'ORPHAN_POSITION', symbol: 'BTCUSDT' }]);
});

test('A-05: a slow tick is not overlapped by the next interval', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  let release!: (rows: PositionRow[]) => void;
  const gate = new Promise<PositionRow[]>((resolve) => { release = resolve; });
  let positionCalls = 0;
  const client = {
    getPositions: async () => {
      positionCalls += 1;
      return gate;
    },
    getOpenAlgos: async () => algosFor(created.id),
    cancelAlgo: async () => ({}),
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => ({ ...input, id: 'a', ts: NOW }) } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    price: async () => ({ last: 100, closed15m: { closeTime: NOW, close: 100 } })
  });

  const first = monitor.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const second = await monitor.tick();
  assert.equal(second.skipped, true);
  assert.equal(second.checked, 0);
  release([position()]);
  await first;
  assert.equal(positionCalls, 1, 'the second tick must not hit the exchange');
});


