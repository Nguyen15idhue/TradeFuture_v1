import test from 'node:test';
import assert from 'node:assert/strict';
import { beSl, checkpointHours, isBarAboveTp1, isBetterSl, shouldPartial, trailSl, TRAIL_BUFFER_ATR, TRAIL_MIN_R } from '../src/execution/exits.js';
import { basePack, validPlan } from './helpers/pack.js';

test('D-02: TP1 is confirmed only by a closed bar on the right side', () => {
  const plan = validPlan(basePack()).plan!;
  assert.equal(isBarAboveTp1(plan, { close: plan.tp1 + 0.01 }), true);
  assert.equal(isBarAboveTp1(plan, { close: plan.tp1 - 0.01 }), false);
  const short = { ...plan, side: -1 as const, entry: 100, sl: 101, tp1: 99 };
  assert.equal(isBarAboveTp1(short, { close: 98.9 }), true);
  assert.equal(isBarAboveTp1(short, { close: 99.1 }), false);
});

test('D-02: BE adds 0.2R only when spread is tight', () => {
  const plan = validPlan(basePack()).plan!;
  const expected = plan.entry + 0.2 * (plan.entry - plan.sl);
  assert.ok(Math.abs(beSl(plan) - expected) < 1e-9);
  const wide = validPlan(basePack((p) => { p.liquidity!.spreadPct = 0.1; })).plan!;
  assert.equal(beSl(wide), wide.entry);
});

test('D-02: trail only improves the stop and never lowers it', () => {
  const plan = validPlan(basePack()).plan!;
  const long = { donchian20Low: 105, donchian20High: 110, atr1h: 2 };
  // 0.5 ATR behind the Donchian edge: 105 - 1 = 104
  assert.ok(Math.abs(trailSl(plan, 100, long) - 104) < 1e-9);
  assert.equal(trailSl(plan, 106, long), 106);
  const shortPlan = { ...plan, side: -1 as const };
  const short = { donchian20Low: 90, donchian20High: 95, atr1h: 2 };
  assert.ok(Math.abs(trailSl(shortPlan, 100, short) - 96) < 1e-9);
  assert.equal(trailSl(shortPlan, 94, short), 94);
});

test('D-02: trail buffer is configurable and guard needs R >= 1', () => {
  const plan = validPlan(basePack()).plan!;
  const long = { donchian20Low: 105, donchian20High: 110, atr1h: 2 };
  assert.ok(Math.abs(trailSl(plan, 100, long, 1) - 103) < 1e-9);
  assert.equal(TRAIL_BUFFER_ATR, 0.5);
  assert.equal(TRAIL_MIN_R, 1);
});

test('D-02: isBetterSl ignores noise smaller than 0.05 ATR', () => {
  const plan = validPlan(basePack()).plan!;
  assert.equal(isBetterSl(plan, 100, 101, 2), true);
  assert.equal(isBetterSl(plan, 100, 100.05, 2), false);
});

test('P-04: bounce checkpoint is 25% of horizon; trend stays 3h', () => {
  const plan = validPlan(basePack()).plan!;
  const bounce = { ...plan, playbook: 'BOUNCE_RECLAIM' as const };
  assert.equal(checkpointHours({ ...bounce, horizonHours: 4 }), 1);
  assert.equal(checkpointHours({ ...bounce, horizonHours: 8 }), 2);
  assert.equal(checkpointHours({ ...bounce, horizonHours: 12 }), 3);
  assert.equal(checkpointHours(plan), 3);
});

test('P-04: only partial when R >= 0 and no confirmation', () => {
  const plan = validPlan(basePack()).plan!;
  const bounce = { ...plan, playbook: 'BOUNCE_RECLAIM' as const };
  assert.equal(shouldPartial(bounce, 0.2, false), true);
  assert.equal(shouldPartial(bounce, -0.1, false), false);
  assert.equal(shouldPartial(bounce, 0.2, true), false);
  assert.equal(shouldPartial(plan, 0.2, false), false);
});

