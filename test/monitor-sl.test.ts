import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRow, PositionRow, PrivateClient } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-11T17:00:00Z');

const plan = (overrides: Partial<TradePlan> = {}): TradePlan => ({
  symbol: 'SOLUSDT',
  side: -1,
  bucket: '4-8h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1.33,
  entry: 57.05,
  sl: 57.81,
  tp1: 56.29,
  tp2: 55.53,
  qty: 31.94,
  stopPct: 1.33,
  feeR: 0.075,
  riskPct: 0.5,
  riskUsdt: 24.27,
  notional: 1822,
  margin: 364,
  timeStop: NOW + 8 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: true,
  tier: 'PROBE',
  spreadPct: 0.0175,
  horizonHours: 8,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0,
  ...overrides
});

const position = (target: TradePlan, mark: number): PositionRow => ({
  symbol: target.symbol,
  positionAmt: String(target.side === 1 ? target.qty : -target.qty),
  entryPrice: String(target.entry),
  markPrice: String(mark),
  unRealizedProfit: '0',
  leverage: '5',
  marginType: 'isolated',
  liquidationPrice: String(target.side === 1 ? target.entry * 0.9 : target.entry * 1.1)
});

const algo = (id: string, suffix: string, triggerPrice: number): AlgoRow => ({
  algoId: suffix === 'sl' ? 1 : suffix === 'tp1' ? 2 : 3,
  symbol: '',
  orderType: suffix === 'sl' ? 'STOP_MARKET' : 'TAKE_PROFIT_MARKET',
  triggerPrice: String(triggerPrice),
  quantity: '0',
  algoStatus: 'NEW',
  clientAlgoId: `${id}-${suffix}`.slice(0, 32)
});

interface SetupOptions {
  plan?: Partial<TradePlan>;
  now?: () => number;
  enteredAt?: number;
  last?: number;
  closed15m?: number;
  dropTp1?: boolean;
  tick?: number | null;
  /** Throw for the new stop? (restore still succeeds unless also true). */
  failMove?: boolean;
  failAll?: boolean;
}

const setup = (options: SetupOptions = {}) => {
  const nowFn = options.now ?? (() => NOW);
  const target = plan(options.plan);
  const plans = new PlanStore(false, nowFn);
  const created = plans.create(target, 60 * 60_000, true);
  plans.markLive(created.id, target.entry);
  created.enteredAt = options.enteredAt ?? NOW;

  const paused = new Set<number>();
  let algos: AlgoRow[] = [
    { ...algo(created.id, 'sl', target.sl), symbol: target.symbol },
    { ...algo(created.id, 'tp1', target.tp1), symbol: target.symbol },
    { ...algo(created.id, 'tp2', target.tp2), symbol: target.symbol }
  ];
  if (options.dropTp1) algos = algos.filter((row) => !row.clientAlgoId?.endsWith('-tp1'));

  const alerts: AlertInput[] = [];
  const cancelled: number[] = [];
  const placed: Array<{ triggerPrice: number; clientAlgoId?: string }> = [];

  const client = {
    getPositions: async () => [position(target, options.last ?? target.entry)],
    getOpenAlgos: async () => algos.map((row) => ({ ...row })),
    cancelAlgo: async (_symbol: string, algoId: number) => {
      paused.add(algoId);
      algos = algos.filter((row) => row.algoId !== algoId);
      cancelled.push(algoId);
      return {};
    },
    placeAlgoOrder: async (request: { triggerPrice: number; clientAlgoId?: string }) => {
      const restore = request.clientAlgoId?.endsWith('-sl') ?? false;
      if (options.failAll || (options.failMove && !restore)) throw new Error('Precision is over the maximum defined for this asset.');
      placed.push({ triggerPrice: request.triggerPrice, clientAlgoId: request.clientAlgoId });
      const row: AlgoRow = {
        algoId: 100 + placed.length,
        symbol: target.symbol,
        orderType: 'STOP_MARKET',
        triggerPrice: String(request.triggerPrice),
        quantity: '0',
        algoStatus: 'NEW',
        clientAlgoId: request.clientAlgoId
      };
      algos = algos.filter((item) => item.clientAlgoId !== request.clientAlgoId).concat(row);
      return row;
    },
    closePosition: async () => ({})
  } as unknown as PrivateClient;

  const monitor = new Monitor({
    client,
    plans,
    alerts: {
      raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: nowFn() }; },
      ack: async () => 1
    } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, nowFn),
    now: nowFn,
    tickSize: options.tick === null ? undefined : async () => options.tick ?? 0.01,
    price: async () => ({
      last: options.last ?? target.entry,
      closed15m: { closeTime: nowFn() - 60_000, close: options.closed15m ?? options.last ?? target.entry }
    })
  });

  return { monitor, plans, created, alerts, cancelled, placed };
};

test('SL move rounds the trigger to the exchange tick (SOL 56.898 -> 56.9)', async () => {
  const { monitor, created, placed, cancelled } = setup({ last: 56.4, dropTp1: true });

  await monitor.tick();

  assert.equal(placed.length, 1, 'one new SL placed');
  assert.equal(placed[0]?.triggerPrice, 56.9, '56.898 must be rounded to tick 0.01');
  assert.equal(created.managedSl, 56.9);
  assert.equal(created.beMoved, true);
  assert.ok(cancelled.includes(1), 'old SL is cancelled only after the new price is valid');
  assert.equal(placed[0]?.clientAlgoId, `${created.id}-sl-v2`.slice(0, 32));
});

test('SL move is skipped when the new trigger is already past last (would fire instantly)', async () => {
  const { monitor, created, placed, cancelled, alerts } = setup({ last: 57, dropTp1: true });

  await monitor.tick();

  assert.equal(placed.length, 0);
  assert.equal(cancelled.length, 0, 'must not cancel protection for an invalid trigger');
  assert.equal(created.managedSl, undefined);
  assert.equal(created.beMoved, undefined);
  assert.ok(alerts.some((entry) => entry.kind === 'SL_MOVE_SKIPPED'));
});

test('failed SL move has a cooldown instead of cancel/restore every tick', async () => {
  let now = NOW;
  const { monitor, placed, alerts } = setup({ now: () => now, last: 56.4, dropTp1: true, failMove: true });

  await monitor.tick();
  assert.equal(placed.length, 1, 'restore only: the new stop was rejected');

  now += 60_000;
  await monitor.tick();
  assert.equal(placed.length, 1, 'within the 5 minute cooldown nothing is touched');

  now += 5 * 60_000;
  await monitor.tick();
  assert.equal(placed.length, 2, 'after the cooldown it may try again');
  assert.equal(alerts.filter((entry) => entry.kind === 'SL_MOVE_FAILED').length, 2);
});

test('BE is armed right after TP1 fill even without a closed 15m bar beyond TP1 (SUI)', async () => {
  const { monitor, created, placed } = setup({
    plan: {
      symbol: 'SUIUSDT', side: -1, entry: 0.5717, sl: 0.5813, tp1: 0.5621, tp2: 0.5525,
      atrPct: 1.136, spreadPct: 0.0175, qty: 1264.2
    },
    tick: 0.0001,
    last: 0.567,
    // Intrabar TP1 touch: the bar closed back above TP1, so the old rule never moved SL.
    closed15m: 0.5657,
    dropTp1: true
  });

  await monitor.tick();

  assert.equal(placed.length, 1);
  assert.equal(placed[0]?.triggerPrice, 0.5698);
  assert.equal(created.beMoved, true);
});

test('D2 checkpoint keeps fee-sized noise and cuts a real hard-R failure', async () => {
  const hold = setup({
    plan: { symbol: 'BTCUSDT', side: 1, entry: 100, sl: 99, tp1: 101, tp2: 102, feeR: 0.08 },
    enteredAt: NOW,
    now: () => NOW + 3 * 3_600_000 + 1,
    last: 99.98
  });
  await hold.monitor.tick();
  assert.equal(hold.created.status, 'ENTERED_LIVE', '-0.02R must not pay the round trip');
  assert.ok(Math.abs(Number(hold.created.rAt3h) + 0.02) < 1e-9);

  const cut = setup({
    plan: { symbol: 'BTCUSDT', side: 1, entry: 100, sl: 99, tp1: 101, tp2: 102, feeR: 0.08 },
    enteredAt: NOW,
    now: () => NOW + 3 * 3_600_000 + 1,
    last: 99.4
  });
  await cut.monitor.tick();
  assert.equal(cut.created.status, 'CANCELLED', '-0.6R is a real failure even with structure intact');
});

test('D2 checkpoint cuts a closed-15m structure break before the hard-R floor', async () => {
  const cut = setup({
    plan: { symbol: 'BTCUSDT', side: 1, entry: 100, sl: 99, tp1: 101, tp2: 102 },
    enteredAt: NOW,
    now: () => NOW + 3 * 3_600_000 + 1,
    last: 99.1,
    closed15m: 99.1
  });
  await cut.monitor.tick();
  assert.equal(cut.created.status, 'CANCELLED');
  assert.equal(cut.created.result, 'CHECKPOINT_3H');
});

test('restore failure is reported separately: the position may be unprotected', async () => {
  const { monitor, alerts } = setup({ last: 56.4, dropTp1: true, failAll: true });

  await monitor.tick();

  assert.ok(alerts.some((entry) => entry.kind === 'SL_MOVE_FAILED'));
  assert.ok(alerts.some((entry) => entry.kind === 'SL_RESTORE_FAILED'));
});
