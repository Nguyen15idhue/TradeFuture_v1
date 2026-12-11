import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRow, PositionRow, PrivateClient } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const plan = (): TradePlan => ({
  symbol: 'BTCUSDT', side: 1, bucket: '4-8h', ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0', ruleHash: 'x'.repeat(64), assetClass: 'crypto', atrPct: 1,
  entry: 100, sl: 99, tp1: 101, tp2: 102, qty: 1, stopPct: 1, feeR: 0.1,
  riskPct: 1, riskUsdt: 48.55, notional: 100, margin: 20,
  timeStop: NOW + 10 * 3_600_000, expiresAt: NOW + 5 * 60_000, probe: false, tier: 'FULL',
  spreadPct: 0.02, horizonHours: 8, playbook: 'TREND', tp1Ratio: 0.4, fundingCostR: 0
});
const position = (): PositionRow => ({
  symbol: 'BTCUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100',
  unRealizedProfit: '0', leverage: '5', marginType: 'isolated', liquidationPrice: '99.5'
});
const algos = (id: string): AlgoRow[] => ['sl', 'tp1', 'tp2'].map((suffix, index) => ({
  algoId: index + 1, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '0',
  quantity: '1', algoStatus: 'NEW', clientAlgoId: `${id}-${suffix}`.slice(0, 32)
}));

test('A-03: checkpoint with no last price is deferred loudly, not skipped silently', async () => {
  const enteredAt = NOW - 4 * 3_600_000;
  const plans = new PlanStore(false, () => enteredAt);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, 100);
  created.enteredAt = enteredAt;

  const alerts: AlertInput[] = [];
  const monitor = new Monitor({
    client: {
      getPositions: async () => [position()],
      getOpenAlgos: async () => algos(created.id),
      closePosition: async () => ({}),
      cancelAlgo: async () => ({})
    } as unknown as PrivateClient,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    // No last/closed bar: this is the IP-ban case.
    price: async () => null
  });

  await monitor.tick();
  assert.ok(alerts.some((alert) => alert.kind === 'CHECKPOINT_DEFERRED'));
  assert.equal(created.rAt3h, null, 'mark must never become rAt3h');
  assert.equal(created.status, 'ENTERED_LIVE', 'position kept, only deferred');
  // A second tick must not spam the same alert.
  await monitor.tick();
  assert.equal(alerts.filter((alert) => alert.kind === 'CHECKPOINT_DEFERRED').length, 1);
});

test('C-02: detector is throttled instead of running every 15s tick', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, 100);
  let calls = 0;
  const monitor = new Monitor({
    client: {
      getPositions: async () => [position()],
      getOpenAlgos: async () => algos(created.id),
      closePosition: async () => ({}),
      cancelAlgo: async () => ({})
    } as unknown as PrivateClient,
    plans,
    alerts: { raise: async (input: AlertInput) => ({ ...input, id: 'a', ts: NOW }) } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal: new Journal(null, () => NOW),
    now: () => NOW,
    price: async () => ({ last: 100.5, closed15m: { closeTime: NOW, close: 100.5 } }),
    detectEveryMs: 60_000,
    detect: async () => { calls += 1; return null; }
  });
  await monitor.tick();
  await monitor.tick();
  assert.equal(calls, 1, 'second tick within the throttle window must not call the detector');
});
