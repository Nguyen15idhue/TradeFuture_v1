import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandService } from '../src/commands/service.js';
import { PlanStore } from '../src/commands/planStore.js';
import { SlowClock } from '../src/slowClock.js';
import type { UniverseService } from '../src/universe.js';
import type { FactPackService } from '../src/factpack.js';
import type { UniverseScanner, ScanRow } from '../src/commands/scan.js';

const row: ScanRow = {
  symbol: 'BTCUSDT', side: 'LONG', pass: 7, fails: [], hours: 8, gates: ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr'],
  trend4: 1, trend1: 1, flow3: 0.6,
  stopPct: 1, atrPct: 1, price: 100, class: 'crypto', feeR: 0.1, qv24h: 100_000_000, changePct: 1
};

const setup = () => {
  let now = 1_000_000;
  let scans = 0;
  const slowClock = new SlowClock();
  const universe = {
    get: async () => ({ env: 'demo', at: now, entries: [], counts: { crypto: 0, tradfi: 0, total: 0 }, universeHash: 'x' })
  } as unknown as UniverseService;
  const scanner = {
    scan: async () => {
      scans += 1;
      return [row];
    }
  } as unknown as UniverseScanner;
  const service = new CommandService({
    universe,
    factPack: {} as FactPackService,
    plans: new PlanStore(false, () => now),
    scanner,
    privateClient: null,
    slowClock,
    now: () => now
  });
  return { service, slowClock, scans: () => scans, advance: (ms: number) => { now += ms; } };
};

test('F-03: scan is cached for 60s and carries asOf/stale', async () => {
  const { service, scans, slowClock } = setup();
  const first = await service.execute('/allsymbol --rows=5');
  assert.equal(first.ok, true);
  assert.equal(scans(), 1);
  assert.equal(slowClock.value(), 1);
  const firstData = first.data as { asOf: number; stale: boolean };
  assert.equal(firstData.stale, false);

  const second = await service.execute('/allsymbol --rows=5');
  assert.equal(scans(), 1);
  const secondData = second.data as { asOf: number; stale: boolean };
  assert.equal(secondData.asOf, firstData.asOf);
  assert.equal(secondData.stale, false);
});

test('F-03: scan refreshes after the 60s TTL and bumps slowVersion', async () => {
  const { service, scans, slowClock, advance } = setup();
  const first = await service.execute('/allsymbol --rows=5');
  const firstData = first.data as { asOf: number };
  advance(61_000);
  const second = await service.execute('/allsymbol --rows=5');
  const secondData = second.data as { asOf: number; stale: boolean };
  assert.equal(scans(), 2);
  assert.equal(slowClock.value(), 2);
  assert.ok(secondData.asOf > firstData.asOf);
  assert.equal(secondData.stale, false);
});

test('F-03: force refresh bypasses the scan cache', async () => {
  const { service, scans } = setup();
  await service.execute('/allsymbol --rows=5');
  await service.execute('/allsymbol --rows=5 --refresh');
  assert.equal(scans(), 2);
});
