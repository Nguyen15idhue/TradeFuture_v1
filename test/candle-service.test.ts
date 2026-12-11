import test from 'node:test';
import assert from 'node:assert/strict';
import { CandleService, type CandleStore } from '../src/store/candleService.js';
import type { Bar } from '../src/collectors/klines.js';
import type { BinanceClient } from '../src/binance.js';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 11, 4, 0, 0);
const LAST_CLOSED_OPEN = Math.floor(NOW / HOUR) * HOUR - HOUR;

const bar = (t: number, close = 100): Bar => ({
  t,
  closeTime: t + HOUR - 1,
  o: close - 1,
  h: close + 1,
  l: close - 2,
  c: close,
  v: 10,
  qv: 1_000,
  trades: 5,
  takerBuyBase: 6,
  takerBuyQuote: 600
});

const series = (count: number, lastOpen = LAST_CLOSED_OPEN): Bar[] =>
  Array.from({ length: count }, (_, index) => bar(lastOpen - (count - 1 - index) * HOUR));

const row = (item: Bar): Array<string | number> => [
  item.t, item.o, item.h, item.l, item.c, item.v, item.closeTime, item.qv, item.trades,
  item.takerBuyBase, item.takerBuyQuote, '0'
];

const setup = (stored: Bar[]) => {
  const calls: Array<{ startTime?: number; limit?: number }> = [];
  let saved: Bar[] = [];
  const store: CandleStore = {
    load: async () => stored,
    save: async (_env, _symbol, _interval, bars) => {
      saved = bars;
      return bars.length;
    }
  };
  const client = {
    getKlines: async (_symbol: string, _interval: string, params: { startTime?: number; limit?: number } = {}) => {
      calls.push(params);
      const start = params.startTime ?? NOW - (params.limit ?? 240) * HOUR;
      const count = Math.max(1, Math.round((NOW - start) / HOUR));
      return series(count, NOW - HOUR).map(row);
    }
  } as unknown as BinanceClient;
  const service = new CandleService({
    client,
    env: 'prod',
    now: () => NOW,
    store,
    minBars: 200
  });
  return { service, calls, saved: () => saved };
};

test('Candle cache: fresh DB history costs zero Binance requests', async () => {
  const history = series(240);
  const { service, calls } = setup(history);
  const bars = await service.history('BTCUSDT', '1h', 240);
  assert.equal(calls.length, 0);
  assert.equal(bars.length, 240);
  assert.equal(bars.at(-1)?.t, LAST_CLOSED_OPEN);
});

test('Candle cache: only the tail is fetched when a new bar closed', async () => {
  const stale = series(240, LAST_CLOSED_OPEN - HOUR);
  const { service, calls, saved } = setup(stale);
  const bars = await service.history('BTCUSDT', '1h', 240);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.startTime, stale.at(-1)?.t);
  assert.equal(saved().length, 2); // re-upsert the last stored bar + the new one
  assert.equal(bars.at(-1)?.t, LAST_CLOSED_OPEN);
  assert.equal(bars.length, 240);
});

test('Candle cache: an empty store triggers one backfill and saves it', async () => {
  const { service, calls, saved } = setup([]);
  const bars = await service.history('BTCUSDT', '1h', 240);
  assert.equal(calls.length, 1);
  assert.ok(saved().length > 0);
  assert.equal(bars.length, 240);
});

test('Candle cache: a network failure falls back to stored bars', async () => {
  const stored = series(200, LAST_CLOSED_OPEN - HOUR);
  const store: CandleStore = { load: async () => stored, save: async () => 0 };
  const client = {
    getKlines: async () => { throw new Error('banned'); }
  } as unknown as BinanceClient;
  const service = new CandleService({ client, env: 'prod', now: () => NOW, store, minBars: 200 });
  const bars = await service.history('BTCUSDT', '1h', 240);
  assert.equal(bars.length, 200);
  assert.equal(bars.at(-1)?.t, LAST_CLOSED_OPEN - HOUR);
});
