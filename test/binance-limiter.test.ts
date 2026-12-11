import test from 'node:test';
import assert from 'node:assert/strict';
import { BinanceLimiter, BinanceBanError } from '../src/util/binanceLimiter.js';
import { endpointWeight } from '../src/binance.js';

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
};

test('Limiter: drains the weight bucket then waits for refill', async () => {
  const c = clock();
  const limiter = new BinanceLimiter({
    weightPerMinute: 60, // 1 weight/s
    maxRequestsPerSecond: 100,
    now: c.now,
    sleep: async (ms) => c.advance(ms)
  });
  const start = c.now();
  await limiter.acquire(30);
  await limiter.acquire(30);
  assert.equal(c.now(), start);
  await limiter.acquire(30);
  assert.ok(c.now() - start >= 30_000, `waited ${c.now() - start}ms`);
});

test('Limiter: caps requests per second independently of weight', async () => {
  const c = clock();
  const limiter = new BinanceLimiter({
    weightPerMinute: 10_000,
    maxRequestsPerSecond: 2,
    now: c.now,
    sleep: async (ms) => c.advance(ms)
  });
  const start = c.now();
  await limiter.acquire(1);
  await limiter.acquire(1);
  await limiter.acquire(1);
  assert.ok(c.now() - start >= 1_000, `waited ${c.now() - start}ms`);
});

test('Limiter: high priority overtakes a queued low-priority scan request', async () => {
  const c = clock();
  let release: (() => void) | null = null;
  const limiter = new BinanceLimiter({
    weightPerMinute: 60, // 1 weight/s
    maxRequestsPerSecond: 100,
    now: c.now,
    sleep: (ms) => new Promise<void>((resolve) => {
      release = () => { c.advance(ms); resolve(); };
    })
  });
  await limiter.acquire(60); // drain
  let highDone = false;
  let lowDone = false;
  const low = limiter.acquire(10, 'low').then(() => { lowDone = true; });
  await Promise.resolve();
  const high = limiter.acquire(10, 'high').then(() => { highDone = true; });
  await Promise.resolve();

  release?.();
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.equal(highDone, true);
  assert.equal(lowDone, false);

  release?.();
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await Promise.all([high, low]);
  assert.equal(lowDone, true);
});

test('Limiter: 418 rejects queued and new requests until the ban expires', async () => {
  const c = clock();
  const limiter = new BinanceLimiter({
    weightPerMinute: 60,
    maxRequestsPerSecond: 100,
    now: c.now,
    sleep: async (ms) => c.advance(ms)
  });
  await limiter.acquire(60); // empty the bucket so the next call queues
  const queued = limiter.acquire(1, 'low');
  const until = c.now() + 60_000;
  limiter.recordBan(until);
  await assert.rejects(queued, (error: unknown) => error instanceof BinanceBanError);
  await assert.rejects(limiter.acquire(1), /chặn IP/);
  assert.equal(limiter.status().banUntil, until);

  c.advance(61_000);
  await limiter.acquire(1);
  assert.equal(limiter.status().banUntil, null);
});

test('Limiter: endpoint weights match Binance tiers', () => {
  assert.equal(endpointWeight('/fapi/v1/klines', { limit: 100 }), 1);
  assert.equal(endpointWeight('/fapi/v1/klines', { limit: 240 }), 2);
  assert.equal(endpointWeight('/fapi/v1/klines', { limit: 1000 }), 5);
  assert.equal(endpointWeight('/fapi/v1/ticker/24hr'), 40);
  assert.equal(endpointWeight('/fapi/v1/ticker/bookTicker', { symbol: 'BTCUSDT' }), 2);
  assert.equal(endpointWeight('/fapi/v1/depth', { limit: 50 }), 2);
  assert.equal(endpointWeight('/fapi/v1/aggTrades', { symbol: 'BTCUSDT' }), 20);
});
