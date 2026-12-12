import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanStore } from '../src/commands/planStore.js';
import { basePack, validPlan } from './helpers/pack.js';

test('list() expires a NEW plan past its TTL so it stops showing as waiting', () => {
  let now = 1_000_000;
  const store = new PlanStore(false, () => now);
  const created = store.create(validPlan(basePack()).plan!, 60_000);
  assert.equal(store.list().length, 1);

  now += 61_000;
  assert.equal(store.list().length, 0);
  assert.equal(store.get(created.id)?.status, 'EXPIRED');
  assert.equal(store.get(created.id)?.result, 'TTL_EXPIRED');
});
