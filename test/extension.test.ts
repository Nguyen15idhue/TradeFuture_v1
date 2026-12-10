import test from 'node:test';
import assert from 'node:assert/strict';
import { canExtendPlan, nextHorizon } from '../src/execution/extension.js';
import { basePack, validPlan } from './helpers/pack.js';

test('D-03: next horizon follows 4h -> 8h -> 24h -> 48h', () => {
  assert.equal(nextHorizon(2), 4);
  assert.equal(nextHorizon(4), 8);
  assert.equal(nextHorizon(8), 24);
  assert.equal(nextHorizon(12), 24);
  assert.equal(nextHorizon(24), 48);
  assert.equal(nextHorizon(48), null);
});

test('D-03: 8h -> 24h is allowed once when reach/rr pass', () => {
  const plan = validPlan(basePack()).plan!;
  assert.equal(plan.horizonHours, 8);
  const check = canExtendPlan(plan);
  assert.equal(check.ok, true);
  assert.equal(check.hours, 24);
});

test('D-03: bounce never extends', () => {
  const plan = { ...validPlan(basePack()).plan!, playbook: 'BOUNCE_RECLAIM' as const };
  assert.equal(canExtendPlan(plan).ok, false);
});

test('D-03: a failed reach/rr in the next bucket blocks extension', () => {
  const plan = { ...validPlan(basePack()).plan!, stopPct: 4.5 };
  assert.equal(canExtendPlan(plan).ok, false);
  const last = { ...validPlan(basePack()).plan!, horizonHours: 48 };
  assert.equal(canExtendPlan(last).ok, false);
});
