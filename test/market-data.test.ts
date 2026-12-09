import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, closedBars, collectKlines, fetchKlines, findGaps, isClosed, parseKline } from '../src/collectors/klines.js';
import { summarizeDepth } from '../src/collectors/depth.js';
import { normalizeFunding, normalizeLs, normalizeOi, oiDelta } from '../src/collectors/derivatives.js';
import type { BinanceClient } from '../src/binance.js';

const NOW = Date.parse('2026-12-09T00:00:00Z');
const row = (t: number, o: number, h: number, l: number, c: number, closeTime: number): Array<string | number> =>
  [t, String(o), String(h), String(l), String(c), '10', closeTime, '100', 5, '6', '60', '0'];

test('parseKline maps all fields', () => {
  const bar = parseKline(row(0, 1, 2, 0.5, 1.5, 60_000));
  assert.deepEqual(bar, {
    t: 0, closeTime: 60_000, o: 1, h: 2, l: 0.5, c: 1.5,
    v: 10, qv: 100, trades: 5, takerBuyBase: 6, takerBuyQuote: 60
  });
});

test('isClosed excludes the forming candle', () => {
  assert.equal(isClosed(parseKline(row(0, 1, 1, 1, 1, NOW - 1)), NOW), true);
  assert.equal(isClosed(parseKline(row(0, 1, 1, 1, 1, NOW + 1)), NOW), false);
});

test('closedBars drops the forming candle', () => {
  const bars = [parseKline(row(0, 1, 1, 1, 1, NOW - 1000)), parseKline(row(900000, 1, 1, 1, 1, NOW + 1000))];
  assert.equal(closedBars(bars, NOW).length, 1);
});

test('aggregate merges 15m into 1h', () => {
  const bars = [
    parseKline(row(0, 1, 2, 0.5, 1.5, 899999)),
    parseKline(row(900000, 1.5, 3, 1, 2.5, 1799999))
  ];
  const merged = aggregate(bars, 3_600_000);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.o, 1);
  assert.equal(merged[0]?.h, 3);
  assert.equal(merged[0]?.l, 0.5);
  assert.equal(merged[0]?.c, 2.5);
  assert.equal(merged[0]?.v, 20);
});

test('findGaps detects a missing candle', () => {
  const bars = [
    parseKline(row(0, 1, 1, 1, 1, 899999)),
    parseKline(row(900000, 1, 1, 1, 1, 1799999)),
    parseKline(row(2700000, 1, 1, 1, 1, 3599999))
  ];
  const gaps = findGaps(bars, 900_000);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]?.to, 2700000);
});

test('fetchKlines paginates with startTime', async () => {
  const rows = [row(0, 1, 1, 1, 1, 899999), row(900000, 1, 1, 1, 1, 1799999)];
  const client = { getKlines: async () => rows } as unknown as BinanceClient;
  const bars = await fetchKlines(client, 'BTCUSDT', '15m', { startTime: 0, endTime: 1_800_000 });
  assert.equal(bars.length, 2);
});

test('collectKlines drops the forming candle', async () => {
  const rows = [row(NOW - 900000, 1, 1, 1, 1, NOW - 1), row(NOW, 1, 1, 1, 1, NOW + 900000)];
  const client = { getKlines: async () => rows } as unknown as BinanceClient;
  const bars = await collectKlines(client, 'BTCUSDT', '15m', 1, NOW);
  assert.equal(bars.length, 1);
});

test('summarizeDepth computes spread, imbalance and thin flag', () => {
  const depth = {
    lastUpdateId: 1,
    bids: [['100', '100'], ['99', '100']] as Array<[string, string]>,
    asks: [['100.1', '100'], ['101', '100']] as Array<[string, string]>
  };
  const summary = summarizeDepth('BTCUSDT', depth, { levels: 2, minUsd: 1, maxSpreadPct: 0.2 }, NOW);
  assert.equal(summary.bidUsd, 19900);
  assert.ok(summary.imbalancePct > 49 && summary.imbalancePct < 51);
  assert.ok(summary.spreadPct > 0.09 && summary.spreadPct < 0.11);
  assert.equal(summary.thin, false);
});

test('derivatives normalizers and oiDelta', () => {
  const funding = normalizeFunding({ symbol: 'BTCUSDT', markPrice: '100', indexPrice: '99', lastFundingRate: '0.0001', nextFundingTime: 123, time: 456 });
  assert.equal(funding.fundingRate, 0.0001);
  assert.equal(funding.nextFundingTime, 123);

  const oi = normalizeOi({ symbol: 'BTCUSDT', sumOpenInterest: '100', sumOpenInterestValue: '10000', timestamp: 1 });
  assert.equal(oi.openInterestUsd, 10000);

  const ls = normalizeLs({ symbol: 'BTCUSDT', longAccount: '0.6', shortAccount: '0.4', longShortRatio: '1.5', timestamp: 1 });
  assert.equal(ls.ratio, 1.5);

  const delta = oiDelta([oi, { ...oi, openInterest: 110, ts: 2 }]);
  assert.equal(delta.abs, 10);
  assert.equal(delta.pct, 10);
});
