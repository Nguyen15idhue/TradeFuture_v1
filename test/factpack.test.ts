import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFactPack, FactPackService, hashFactPack, validateFactPack, type FactPackInput } from '../src/factpack.js';
import { sessionAt } from '../src/sessions.js';
import type { Bar } from '../src/collectors/klines.js';
import type { BinanceClient } from '../src/binance.js';
import type { UniverseService, UniverseSnapshot } from '../src/universe.js';
import type { CorrelationService, CorrelationSnapshot } from '../src/features/correlation.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');

const bars = (n: number, step: number): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const price = 100 + i * 0.1;
    return {
      t: NOW - (n - i) * step, closeTime: NOW - (n - i - 1) * step - 1,
      o: price, h: price + 1, l: price - 1, c: price + 0.5,
      v: 10, qv: 100, trades: 1, takerBuyBase: 5, takerBuyQuote: 55
    };
  });

const input = (): FactPackInput => ({
  symbol: 'BTCUSDT',
  class: 'crypto',
  dataEnv: 'prod',
  execEnv: 'demo',
  now: NOW,
  bars: { m15: bars(60, 900_000), h1: bars(220, 3_600_000), h4: bars(220, 14_400_000), d1: bars(120, 86_400_000) },
  book: { bid: 100, ask: 100.1 },
  derivatives: {
    symbol: 'BTCUSDT',
    funding: { symbol: 'BTCUSDT', fundingRate: 0.0001, markPrice: 100.05, nextFundingTime: NOW + 3_600_000, ts: NOW },
    oi: { symbol: 'BTCUSDT', ts: NOW, openInterest: 1000, openInterestUsd: 100_000 },
    ls: { symbol: 'BTCUSDT', ts: NOW, longAccount: 0.6, shortAccount: 0.4, ratio: 1.5 },
    topLs: null,
    oiDelta: { abs: 10, pct: 1 }
  },
  depth: { lastUpdateId: 1, E: NOW, T: NOW, bids: [['100', '10']], asks: [['100.1', '10']] },
  correlation: { btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1.1, ts: NOW },
  session: sessionAt(NOW),
  contract: { tickSize: 0.1, stepSize: 0.001, minNotional: 5, maxLeverage: null },
  newsRisk: false,
  cvd: 5
});

test('buildFactPack produces a valid pack with stable hash', () => {
  const pack = buildFactPack(input());
  assert.equal(pack.valid, true);
  assert.equal(pack.hash.length, 64);
  assert.equal(pack.dataEnv, 'prod');
  assert.equal(pack.execEnv, 'demo');
  assert.equal(pack.source, 'binance');
  assert.ok((pack.structure.ema20_1h ?? 0) > 0);
  assert.ok((pack.structure.ema200_1h ?? 0) > 0);
  assert.ok((pack.structure.ema200_4h ?? 0) > 0);
  assert.ok((pack.structure.donchian55High ?? 0) > 0);
  assert.ok((pack.structure.donchian55Low ?? 0) > 0);
  assert.equal(pack.hash, buildFactPack(input()).hash);
});

test('validateFactPack rejects zero or crossed book prices', () => {
  const zero = input();
  zero.book = { bid: 0, ask: 0 };
  const zeroCheck = validateFactPack(buildFactPack(zero));
  assert.equal(zeroCheck.valid, false);
  assert.ok(zeroCheck.missing.includes('price.last'));
  assert.ok(zeroCheck.missing.includes('price.bid'));

  const crossed = input();
  crossed.book = { bid: 101, ask: 100 };
  assert.ok(validateFactPack(buildFactPack(crossed)).missing.includes('price.spread'));
});

test('hash changes when price changes', () => {
  const first = buildFactPack(input());
  const changed = input();
  changed.book = { bid: 101, ask: 101.1 };
  assert.notEqual(first.hash, buildFactPack(changed).hash);
});

test('validateFactPack lists missing fields', () => {
  const pack = buildFactPack(input());
  pack.contract = null;
  pack.structure.ema20_1h = null;
  const check = validateFactPack(pack);
  assert.equal(check.valid, false);
  assert.ok(check.missing.includes('contract'));
  assert.ok(check.missing.includes('structure.ema20_1h'));
});

test('hashFactPack ignores hash/valid/missing', () => {
  const pack = buildFactPack(input());
  const { hash, valid, missing, ...rest } = pack;
  assert.equal(hashFactPack(rest), hash);
  assert.equal(valid, true);
  assert.deepEqual(missing, []);
});

test('A-02: stale funding makes the pack invalid', () => {
  const stale = input();
  stale.derivatives.funding!.ts = NOW - 61_000;
  const pack = buildFactPack(stale);
  assert.equal(pack.valid, false);
  assert.ok(pack.missing.includes('stale_funding'));
});

test('A-02: depth without a timestamp is invalid', () => {
  const missing = input();
  missing.depth = { lastUpdateId: 1, bids: [['100', '10']], asks: [['100.1', '10']] };
  const pack = buildFactPack(missing);
  assert.equal(pack.valid, false);
  assert.ok(pack.missing.includes('missing_depth_ts'));
});

test('A-02: clock skew above 2s blocks the pack', () => {
  const skewed = input();
  skewed.serverSkewMs = 3_000;
  const pack = buildFactPack(skewed);
  assert.equal(pack.valid, false);
  assert.ok(pack.missing.includes('clock_skew'));
});

test('A-02: fresh sources expose per-source asOf for citations', () => {
  const pack = buildFactPack(input());
  assert.equal(pack.valid, true);
  assert.deepEqual(pack.missing, []);
  assert.equal(pack.context.asOf.price, NOW);
  assert.equal(pack.context.asOf.depth, NOW);
  assert.equal(pack.context.asOf.funding, NOW);
  assert.equal(pack.context.asOf.oi, NOW);
});

test('A-01: unknown news is a risk, not an all-clear', () => {
  const unknown = input();
  unknown.newsRisk = false;
  unknown.newsStatus = 'unknown';
  const blocked = buildFactPack(unknown);
  assert.equal(blocked.context.newsStatus, 'unknown');
  assert.equal(blocked.context.newsRisk, true);

  const ok = input();
  ok.newsRisk = false;
  ok.newsStatus = 'ok';
  ok.news = [{ id: 'n1', title: 'ETF inflows', ts: NOW, source: 'rss' }];
  const fresh = buildFactPack(ok);
  assert.equal(fresh.context.newsStatus, 'ok');
  assert.equal(fresh.context.newsRisk, false);
  assert.equal(fresh.context.news.length, 1);
});

const klineRows = (n: number, step: number): Array<Array<string | number>> =>
  bars(n, step).map((bar) => [bar.t, String(bar.o), String(bar.h), String(bar.l), String(bar.c), '10', bar.closeTime, '100', 1, '5', '55', '0']);

test('A-02: an explicit stale OI asOf is still rejected', () => {
  const stale = input();
  stale.asOf = { oi: NOW - 5 * 60_000 };
  const pack = buildFactPack(stale);
  assert.equal(pack.valid, false);
  assert.ok(pack.missing.includes('stale_oi'));
});

test('FactPackService builds and caches for 15s', async () => {
  let klineCalls = 0;
  const client = {
    getKlines: async () => { klineCalls += 1; return klineRows(220, 3_600_000); },
    getBookTicker: async () => ({ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.1', bidQty: '1', askQty: '1' }),
    getDepth: async () => ({ lastUpdateId: 1, E: NOW, T: NOW, bids: [['100', '10']], asks: [['100.1', '10']] }),
    getAggTrades: async () => [{ a: 1, p: '100', q: '1', T: NOW, m: false }],
    getPremiumIndex: async () => ({ symbol: 'BTCUSDT', markPrice: '100', indexPrice: '100', lastFundingRate: '0.0001', nextFundingTime: NOW + 1000, time: NOW }),
    getOpenInterestHist: async () => [{ symbol: 'BTCUSDT', sumOpenInterest: '1000', sumOpenInterestValue: '100000', timestamp: NOW }],
    getLongShortRatio: async () => [{ symbol: 'BTCUSDT', longAccount: '0.6', shortAccount: '0.4', longShortRatio: '1.5', timestamp: NOW }],
    getTopTraderRatio: async () => []
  } as unknown as BinanceClient;

  const snapshot: UniverseSnapshot = {
    env: 'demo', at: NOW, universeHash: 'x', counts: { crypto: 1, tradfi: 0, total: 1 },
    entries: [{
      symbol: 'BTCUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT',
      onboardDate: NOW - 100 * 86_400_000, filters: { tickSize: 0.1, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0, maxPrice: 1e9, minNotional: 5 },
      filtersHash: 'h', maxLeverage: null, qv24h: 100_000_000, lastPrice: 100, changePct: 1
    }]
  };
  const universe = { get: async () => snapshot } as unknown as UniverseService;
  const correlation = { get: async () => ({ btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1.1, ts: NOW }) } as unknown as CorrelationService;

  const service = new FactPackService({ client, dataEnv: 'prod', execEnv: 'demo', universe, correlation, now: () => NOW });
  const first = await service.build('BTCUSDT');
  assert.equal(first.valid, true);
  const callsAfterFirst = klineCalls;
  const second = await service.build('BTCUSDT');
  assert.equal(second.hash, first.hash);
  assert.equal(klineCalls, callsAfterFirst);
});

test('A-02: OI bucket timestamp does not make a freshly fetched pack stale', async () => {
  // Binance timestamps OI with the 5m bucket boundary; it is legitimately up to 5m
  // old even though the snapshot was just fetched. The pack must stay valid.
  const client = {
    getKlines: async () => klineRows(220, 3_600_000),
    getBookTicker: async () => ({ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.1', bidQty: '1', askQty: '1' }),
    getDepth: async () => ({ lastUpdateId: 1, E: NOW, T: NOW, bids: [['100', '10']], asks: [['100.1', '10']] }),
    getAggTrades: async () => [{ a: 1, p: '100', q: '1', T: NOW, m: false }],
    getPremiumIndex: async () => ({ symbol: 'BTCUSDT', markPrice: '100', indexPrice: '100', lastFundingRate: '0.0001', nextFundingTime: NOW + 1000, time: NOW }),
    getOpenInterestHist: async () => [{ symbol: 'BTCUSDT', sumOpenInterest: '1000', sumOpenInterestValue: '100000', timestamp: NOW - 4 * 60_000 - 35_000 }],
    getLongShortRatio: async () => [{ symbol: 'BTCUSDT', longAccount: '0.6', shortAccount: '0.4', longShortRatio: '1.5', timestamp: NOW }],
    getTopTraderRatio: async () => []
  } as unknown as BinanceClient;
  const snapshot: UniverseSnapshot = {
    env: 'demo', at: NOW, universeHash: 'x', counts: { crypto: 1, tradfi: 0, total: 1 },
    entries: [{
      symbol: 'BTCUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT',
      onboardDate: NOW - 100 * 86_400_000, filters: { tickSize: 0.1, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0, maxPrice: 1e9, minNotional: 5 },
      filtersHash: 'h', maxLeverage: null, qv24h: 100_000_000, lastPrice: 100, changePct: 1
    }]
  };
  const universe = { get: async () => snapshot } as unknown as UniverseService;
  const correlation = { get: async () => ({ btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1.1, ts: NOW }) } as unknown as CorrelationService;
  const service = new FactPackService({ client, dataEnv: 'prod', execEnv: 'demo', universe, correlation, now: () => NOW });
  const pack = await service.build('BTCUSDT');
  assert.equal(pack.valid, true);
  assert.deepEqual(pack.missing, []);
  assert.equal(pack.context.asOf.oi, NOW);
});
