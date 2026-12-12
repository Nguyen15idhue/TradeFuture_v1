import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import type { AlertBus } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { PrivateClient } from '../src/exchange/private.js';

const NOW = Date.parse('2026-12-12T00:00:00Z');

const build = (client: PrivateClient, now: () => number) => new Monitor({
  client,
  plans: new PlanStore(false, now),
  alerts: { raise: async (input) => ({ ...input, id: 'a', ts: now() }) } as unknown as AlertBus,
  killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
  now
});

test('monitor backs off after a failed exchange poll instead of hammering every 15s', async () => {
  let now = NOW;
  let calls = 0;
  let failing = true;
  const client = {
    getPositions: async () => {
      calls += 1;
      if (failing) throw new TypeError('fetch failed');
      return [];
    },
    getOpenAlgos: async () => []
  } as unknown as PrivateClient;
  const monitor = build(client, () => now);

  const first = await monitor.tick();
  assert.equal(first.skipped, true);
  assert.match(String(first.error), /fetch failed/);
  assert.equal(calls, 1);

  now += 5_000; // inside the 15s backoff
  const second = await monitor.tick();
  assert.equal(second.skipped, true);
  assert.equal(calls, 1, 'no REST call during backoff');

  now += 20_000; // past the backoff
  failing = false;
  const third = await monitor.tick();
  assert.equal(third.skipped, false);
  assert.equal(calls, 2);
});
