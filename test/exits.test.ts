import test from 'node:test';
import assert from 'node:assert/strict';
import { beSl, isBarAboveTp1, isBetterSl, trailSl } from '../src/execution/exits.js';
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
  assert.ok(Math.abs(trailSl(plan, 100, long) - 104.6) < 1e-9);
  assert.equal(trailSl(plan, 106, long), 106);
  const shortPlan = { ...plan, side: -1 as const };
  const short = { donchian20Low: 90, donchian20High: 95, atr1h: 2 };
  assert.ok(Math.abs(trailSl(shortPlan, 100, short) - 95.4) < 1e-9);
  assert.equal(trailSl(shortPlan, 94, short), 94);
});

test('D-02: isBetterSl ignores noise smaller than 0.05 ATR', () => {
  const plan = validPlan(basePack()).plan!;
  assert.equal(isBetterSl(plan, 100, 101, 2), true);
  assert.equal(isBetterSl(plan, 100, 100.05, 2), false);
});
