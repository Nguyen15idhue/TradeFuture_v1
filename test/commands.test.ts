import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../src/commands/parser.js';
import { PlanStore } from '../src/commands/planStore.js';
import { RateLimiter } from '../src/util/rateLimit.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = 1_000_000;

const plan = (entry = 100): TradePlan => ({
  symbol: 'BTCUSDT', assetClass: 'crypto', side: 1, bucket: '4-8h', ruleset: ['trend4'], ruleVersion: '2.0.0', ruleHash: 'h',
  entry, sl: 98.7, tp1: 101.3, tp2: 102.6, qty: 1, stopPct: 1.3, feeR: 0.077, riskPct: 1, riskUsdt: 48,
  notional: 100, margin: 20, timeStop: 0, expiresAt: Date.now() + 300_000, probe: false, tier: 'FULL', spreadPct: 0.02, horizonHours: 8, playbook: 'TREND', tp1Ratio: 0.4, fundingCostR: 0
});

test('parser accepts commands and rejects free text for orders', () => {
  assert.deepEqual(parseCommand('/help'), { kind: 'command', name: 'help', args: [], raw: '/help' });
  assert.equal(parseCommand('/onesymbol BTCUSDT 8').kind, 'command');
  assert.equal(parseCommand('/plan BTCUSDT 8 long').kind, 'command');
  const free = parseCommand('mua BTC giúp tôi');
  assert.equal(free.kind, 'free_text');
  assert.equal(parseCommand('/unknown').kind, 'invalid');
  assert.equal(parseCommand('/plan BTCUSDT').kind, 'invalid');
  assert.equal(parseCommand('/status x').kind, 'invalid');
});

test('PlanStore is idempotent, checks TTL and drift', () => {
  let now = 1_000_000;
  const store = new PlanStore(false, () => now);
  const created = store.create(plan(100), 60_000, true);
  assert.equal(store.enter(created.id, 100.1).ok, true);
  const again = store.enter(created.id, 100.1);
  assert.equal(again.ok, true);
  assert.equal(again.already, true);

  const second = store.create(plan(100), 60_000, true);
  assert.equal(store.enter(second.id, 101).code, 'PLAN_DRIFT');

  const third = store.create(plan(100), 60_000, true);
  now += 61_000;
  assert.equal(store.enter(third.id, 100).code, 'PLAN_EXPIRED');
});

test('PlanStore blocks unapproved and cancelled plans', () => {
  const store = new PlanStore(false, () => NOW);
  const unapproved = store.create(plan(100), 5 * 60_000);
  assert.equal(store.enter(unapproved.id, 100).code, 'PLAN_NOT_APPROVED');

  const cancelled = store.create(plan(100), 5 * 60_000, true);
  cancelled.status = 'CANCELLED';
  assert.equal(store.enter(cancelled.id, 100).code, 'PLAN_CANCELLED');
});

test('RateLimiter blocks after the limit and recovers after the window', () => {
  let now = 0;
  const limiter = new RateLimiter(2, 1000, () => now);
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), false);
  now = 1001;
  assert.equal(limiter.allow('ip'), true);
});
