import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpointStructureAt } from '../src/execution/exits.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-12T14:08:00Z');

const plan = (overrides: Partial<TradePlan> = {}): TradePlan => ({
  symbol: 'TESTUSDT',
  side: 1,
  bucket: '8-24h',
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
  feeR: 0.08,
  riskPct: 0.5,
  riskUsdt: 24,
  notional: 100,
  margin: 20,
  timeStop: NOW + 12 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.01,
  horizonHours: 12,
  playbook: 'TREND',
  tp1Ratio: 0.4,
  fundingCostR: 0,
  ...overrides
});

const bar = (close: number, closeTime = NOW - 60_000) => ({ closeTime, close });

test('WLD: a SHORT far below its swing is intact at the 3h checkpoint', () => {
  const wld = plan({
    symbol: 'WLDUSDT',
    side: -1,
    entry: 0.201,
    sl: 0.2048,
    tp1: 0.1972,
    tp2: 0.1934,
    atrPct: 1.0391595403250609,
    stopPct: 1.8905472636815908
  });
  const result = checkpointStructureAt(wld, bar(0.2014), NOW);
  assert.ok(result);
  assert.equal(result!.broken, false);
  assert.ok(Math.abs(result!.level - 0.20417) < 0.00001);
  assert.ok(result!.buffer > 0);
});

test('WLD: a closed 15m above the swing + buffer breaks the SHORT structure', () => {
  const wld = plan({
    symbol: 'WLDUSDT',
    side: -1,
    entry: 0.201,
    sl: 0.2048,
    tp1: 0.1972,
    tp2: 0.1934,
    atrPct: 1.0391595403250609,
    stopPct: 1.8905472636815908
  });
  assert.equal(checkpointStructureAt(wld, bar(0.205), NOW)!.broken, true);
});

test('PEPE: a LONG above its swing is intact despite being -0.59R', () => {
  const pepe = plan({
    symbol: '1000PEPEUSDT',
    side: 1,
    entry: 0.0036441,
    sl: 0.0035662,
    tp1: 0.003722,
    tp2: 0.0037999,
    atrPct: 1.442355555181679,
    stopPct: 2.137702038912217
  });
  const result = checkpointStructureAt(pepe, bar(0.003603), NOW);
  assert.ok(result);
  assert.equal(result!.broken, false);
});

test('PEPE: a closed 15m below the swing breaks the LONG structure', () => {
  const pepe = plan({
    symbol: '1000PEPEUSDT',
    side: 1,
    entry: 0.0036441,
    sl: 0.0035662,
    tp1: 0.003722,
    tp2: 0.0037999,
    atrPct: 1.442355555181679,
    stopPct: 2.137702038912217
  });
  assert.equal(checkpointStructureAt(pepe, bar(0.00357), NOW)!.broken, true);
});

test('stale 15m bar, BOUNCE playbook, or a swing too close to entry returns null (defer)', () => {
  const p = plan();
  assert.equal(checkpointStructureAt(p, bar(99.4, NOW - 21 * 60_000), NOW), null);
  assert.equal(checkpointStructureAt(plan({ playbook: 'BOUNCE_RECLAIM' }), bar(99.4), NOW), null);
  // atrPct 2% -> level is within half a stop of entry.
  assert.equal(checkpointStructureAt(plan({ atrPct: 2 }), bar(99.4), NOW), null);
  assert.equal(checkpointStructureAt(p, null, NOW), null);
});

test('missing atrPct falls back to |entry - sl|', () => {
  const p = plan({ atrPct: undefined });
  const result = checkpointStructureAt(p, bar(99.4), NOW);
  assert.ok(result);
  assert.equal(result!.atr, 1);
  assert.equal(result!.broken, false);
});
