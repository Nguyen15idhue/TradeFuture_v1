import test from 'node:test';
import assert from 'node:assert/strict';
import { ScanService, smallUniverseNote, type ScanEvent } from '../src/commands/scanService.js';
import type { ScanRow, ScanOptions } from '../src/commands/scan.js';
import type { UniverseEntry, UniverseService } from '../src/universe.js';

const entry = (symbol: string): UniverseEntry => ({
  symbol,
  contractType: 'PERPETUAL',
  status: 'TRADING',
  baseAsset: symbol.replace('USDT', ''),
  quoteAsset: 'USDT',
  onboardDate: 0,
  filters: { tickSize: 0.01, stepSize: 0.01, minQty: 0.01, maxQty: 1000, minPrice: 0, maxPrice: 1e9, minNotional: 5 },
  filtersHash: 'h',
  maxLeverage: null,
  qv24h: 100_000_000,
  lastPrice: 100,
  changePct: 1
});

const row = (symbol: string, pass = 6): ScanRow => ({
  symbol,
  side: 'LONG',
  pass,
  fails: pass >= 7 ? [] : ['corr'],
  hours: 8,
  gates: ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr'],
  trend4: 1,
  trend1: 1,
  flow3: 0.6,
  stopPct: 1,
  atrPct: 1,
  price: 100,
  class: 'crypto',
  feeR: 0.1,
  qv24h: 100_000_000,
  changePct: 1
});

const universe = (symbols: string[]): UniverseService => ({
  get: async () => ({
    env: 'demo',
    at: 0,
    entries: symbols.map(entry),
    counts: { crypto: symbols.length, tradfi: 0, total: symbols.length },
    universeHash: 'x'
  })
}) as unknown as UniverseService;

const scanOptions = (options: ScanOptions | undefined): ScanOptions => options ?? {};

test('ScanService: concurrent callers share a single sweep', async () => {
  let scans = 0;
  const scanner = {
    scan: async (entries: UniverseEntry[], options?: ScanOptions) => {
      scans += 1;
      const rows = entries.map((item, index) => row(item.symbol, index === 0 ? 7 : 5));
      scanOptions(options).onProgress?.({ scanned: entries.length, total: entries.length, failed: 0, batch: rows, error: null });
      return rows;
    }
  };
  const service = new ScanService({
    universe: universe(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']),
    scanner,
    scanEnv: 'demo',
    intervalMs: 0,
    requestGapMs: 0,
    now: () => 1_000_000
  });

  const [first, second] = await Promise.all([
    service.run({ hours: 8 }),
    service.run({ hours: 8 })
  ]);
  assert.equal(scans, 1);
  assert.equal(first.rows.length, 3);
  assert.equal(second.rows.length, 3);
  assert.equal(service.view().phase, 'done');
  assert.equal(service.view().pass6, 1);
  assert.equal(service.view().pass7, 1);
});

test('ScanService: progress events drive a live view', async () => {
  let now = 1_000_000;
  const events: ScanEvent[] = [];
  const scanner = {
    scan: async (entries: UniverseEntry[], options?: ScanOptions) => {
      const rows = entries.map((item) => row(item.symbol));
      options?.onProgress?.({ scanned: 1, total: entries.length, failed: 0, batch: [rows[0]!], error: null });
      options?.onProgress?.({ scanned: entries.length, total: entries.length, failed: 0, batch: rows.slice(1), error: null });
      return rows;
    }
  };
  const service = new ScanService({
    universe: universe(['BTCUSDT', 'ETHUSDT']),
    scanner,
    scanEnv: 'demo',
    intervalMs: 0,
    requestGapMs: 0,
    now: () => now
  });
  service.subscribe((event) => events.push(event));
  const outcome = await service.run({ hours: 8 });
  assert.equal(outcome.ok, true);
  assert.deepEqual(events.map((event) => event.type), ['scan_started', 'scan_progress', 'scan_progress', 'scan_done']);
  const view = service.view();
  assert.equal(view.scanned, 2);
  assert.equal(view.resolved, 2);
  assert.equal(view.ratePerSec > 0, true);
});

test('ScanService: query returns immediately while the sweep runs', async () => {
  let release: (() => void) | null = null;
  const scanner = {
    scan: async (entries: UniverseEntry[]) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return entries.map((item) => row(item.symbol));
    }
  };
  const service = new ScanService({
    universe: universe(['BTCUSDT', 'ETHUSDT']),
    scanner,
    scanEnv: 'demo',
    intervalMs: 0,
    requestGapMs: 0,
    now: () => 1_000_000
  });
  const result = service.query({ hours: 8, rowLimit: 10 });
  assert.equal(result.data.running, true);
  assert.equal(result.data.progress.phase, 'running');
  assert.equal(result.data.rows.length, 0);
  assert.equal(result.ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  release?.();
  await service.run({ hours: 8 });
  assert.equal(service.view().phase, 'done');
});

test('ScanService: cache is reused inside the TTL and refreshed after it', async () => {
  let now = 1_000_000;
  let scans = 0;
  const scanner = {
    scan: async (entries: UniverseEntry[]) => {
      scans += 1;
      return entries.map((item) => row(item.symbol));
    }
  };
  const service = new ScanService({
    universe: universe(['BTCUSDT']),
    scanner,
    scanEnv: 'demo',
    intervalMs: 0,
    cacheTtlMs: 60_000,
    requestGapMs: 0,
    now: () => now
  });
  const first = await service.run({ hours: 8 });
  const second = await service.run({ hours: 8 });
  assert.equal(scans, 1);
  assert.equal(second.fromCache, true);
  assert.equal(second.at, first.at);

  now += 61_000;
  const third = await service.run({ hours: 8 });
  assert.equal(scans, 2);
  assert.equal(third.fromCache, false);
  assert.ok(third.at > first.at);
});

test('ScanService: a Binance ban surfaces as an error view, not a hang', async () => {
  const service = new ScanService({
    universe: universe(['BTCUSDT']),
    scanner: {
      scan: async () => {
        throw new Error('Way too many requests; IP banned until 1796961657319');
      }
    },
    scanEnv: 'demo',
    intervalMs: 0,
    requestGapMs: 0,
    now: () => 1_000_000
  });
  const outcome = await service.run({ hours: 8, refresh: true });
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? '', /banned/);
  const view = service.view();
  assert.equal(view.phase, 'error');
  assert.match(view.error ?? '', /banned/);
  const queried = service.query({ hours: 8 });
  assert.equal(queried.data.running, false);
  assert.match(queried.data.error ?? '', /banned/);
});

test('smallUniverseNote explains a narrow universe and stays quiet above 100', () => {
  const note = smallUniverseNote(94, 30_000_000);
  assert.ok(note);
  assert.match(note!, /94 symbol/);
  assert.match(note!, /30M/);
  assert.match(note!, /20M/);
  assert.equal(smallUniverseNote(118, 20_000_000), null);
  assert.equal(smallUniverseNote(0, 30_000_000), null);
});
