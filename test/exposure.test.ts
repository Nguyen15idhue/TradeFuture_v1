import test from 'node:test';
import assert from 'node:assert/strict';
import { sameSideExposure, sideLabel } from '../src/execution/exposure.js';
import type { PlanStatus, StoredPlan } from '../src/commands/planStore.js';
import type { TradePlan } from '../src/rules/plan.js';

const stored = (side: 1 | -1, status: PlanStatus, id = `pln_${side}_${status}_${Math.random()}`): StoredPlan => ({
  id,
  plan: { symbol: `S${id}`, side } as TradePlan,
  createdAt: 0,
  expiresAt: 0,
  status,
  approved: true,
  rAt3h: null
});

test('same-side cap blocks the third live short', () => {
  const plans = [stored(-1, 'ENTERED_LIVE'), stored(-1, 'ENTERED_LIVE'), stored(-1, 'NEW')];
  const check = sameSideExposure(plans, -1, 2);
  assert.equal(check.ok, false);
  assert.equal(check.openSameSide, 2);
  assert.equal(check.limit, 2);
});

test('same-side cap ignores paper entries and the opposite side', () => {
  const plans = [
    stored(-1, 'ENTERED_LIVE'),
    stored(-1, 'ENTERED_PAPER'),
    stored(1, 'ENTERED_LIVE'),
    stored(-1, 'CANCELLED')
  ];
  const check = sameSideExposure(plans, -1, 2);
  assert.equal(check.ok, true);
  assert.equal(check.openSameSide, 1);
});

test('same-side cap can be disabled with 0', () => {
  const plans = [stored(1, 'ENTERED_LIVE'), stored(1, 'ENTERED_LIVE'), stored(1, 'ENTERED_LIVE')];
  assert.equal(sameSideExposure(plans, 1, 0).ok, true);
  assert.equal(sideLabel(-1), 'SHORT');
  assert.equal(sideLabel(1), 'LONG');
});
