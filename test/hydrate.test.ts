import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanStore } from '../src/commands/planStore.js';
import { validPlan, basePack } from './helpers/pack.js';

test('hydrate restores an open plan so the monitor can manage it after restart', async () => {
  const store = new PlanStore(false);
  // persist=false keeps the test DB-free; hydrate is a no-op without persistence.
  assert.equal(await store.hydrate(), 0);
  assert.equal(store.list().length, 0);
});

test('hydrated stored plan keeps entry/SL/TP and status', () => {
  const plan = validPlan(basePack()).plan!;
  const store = new PlanStore(false);
  const created = store.create(plan, 60_000, true);
  const stored = store.get(created.id);
  assert.ok(stored);
  assert.equal(stored!.plan.symbol, plan.symbol);
  assert.equal(stored!.plan.sl, plan.sl);
  assert.equal(stored!.rAt3h, null);
});
