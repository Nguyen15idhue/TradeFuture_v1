import test from 'node:test';
import assert from 'node:assert/strict';
import { adx, atr, donchian, ema, last, rsi, sessionStart, vwap } from '../src/features/indicators.js';
import { distanceAtr, higherLows, rangeInfo, swingHighLow } from '../src/features/structure.js';
import { absorption, cvd, deltaSlope, flowDivergence, takerRatio } from '../src/features/flow.js';
import { beta, computeCorrelation, counterBeta, pctChange } from '../src/features/correlation.js';
import { SessionCalendar, isTradFiOpen, sessionAt } from '../src/sessions.js';
import type { Bar } from '../src/collectors/klines.js';

const bar = (t: number, o: number, h: number, l: number, c: number, v = 10, qv = 100, tbq = 60): Bar => ({
  t, closeTime: t + 59_999, o, h, l, c, v, qv, trades: 1, takerBuyBase: 0, takerBuyQuote: tbq
});

test('ema seeds with SMA then smooths', () => {
  const values = ema([1, 2, 3, 4, 5], 3);
  assert.equal(values[2], 2);
  assert.equal(values[3], 3);
  assert.equal(values[4], 4);
  assert.equal(values[1], null);
});

test('atr is the average true range', () => {
  const bars = Array.from({ length: 20 }, (_, i) => bar(i * 60_000, 10, 11, 9, 10));
  assert.equal(last(atr(bars, 14)), 2);
});

test('adx is positive on a trend and null during warmup', () => {
  const bars = Array.from({ length: 60 }, (_, i) => bar(i * 60_000, i, i + 2, i - 1, i + 1));
  const values = adx(bars, 14);
  assert.equal(values[10], null);
  assert.equal(values[26], null);
  assert.ok(values[27] !== null && values[27]! > 0);
  assert.equal(values.length, bars.length);
  const value = last(values);
  assert.ok(value !== null && value > 0);
});

test('donchian and vwap', () => {
  const bars = [bar(0, 1, 2, 0, 1), bar(60_000, 1, 3, 1, 2), bar(120_000, 2, 4, 2, 3)];
  const { upper, lower } = donchian(bars, 2);
  assert.equal(upper[1], 3);
  assert.equal(lower[1], 0);
  assert.equal(vwap(bars), (1 + 2 + 3) / 3);
});

test('rangeInfo handles narrow ranges and position', () => {
  const bars = [bar(0, 1, 1, 1, 1), bar(1, 1, 1, 1, 1)];
  assert.equal(rangeInfo(bars, 2)?.position, 0.5);
  const wide = [bar(0, 1, 5, 1, 5)];
  assert.equal(rangeInfo(wide, 1)?.position, 1);
});

test('swing and distanceAtr', () => {
  const bars = [bar(0, 1, 3, 1, 2), bar(1, 2, 4, 2, 3)];
  assert.deepEqual(swingHighLow(bars, 2), { high: 4, low: 1 });
  assert.equal(distanceAtr(10, 8, 2), 1);
  assert.equal(distanceAtr(10, null, 2), null);
});

test('flow metrics', () => {
  const bars = [bar(0, 1, 1, 1, 1, 10, 100, 60), bar(1, 1, 1, 1, 1, 10, 100, 40)];
  assert.equal(takerRatio(bars, 2), 0.5);
  assert.equal(takerRatio(bars, 3), null);
  assert.equal(cvd([{ a: 1, p: '1', q: '2', T: 1, m: false }, { a: 2, p: '1', q: '1', T: 2, m: true }]), 1);
  assert.ok(deltaSlope([1, 2, 3]) > 0);
});

test('absorption flags heavy opposite flow', () => {
  const bars = [
    ...Array.from({ length: 5 }, (_, i) => bar(i, 10, 10, 10, 10, 10, 100, 50)),
    bar(5, 10, 10, 9, 9.2, 30, 100, 70)
  ];
  assert.equal(absorption(bars, 5), true);
});

test('flowDivergence detects price down with flow up', () => {
  const bars = Array.from({ length: 15 }, (_, i) => bar(i, 100 - i, 100 - i, 100 - i, 100 - i, 10, 100, 20 + i * 5));
  assert.equal(flowDivergence(bars, 15), 'bullish');
});

test('correlation beta and changes', () => {
  const change = pctChange([100, 110], 1);
  assert.ok(change !== null && Math.abs(change - 10) < 1e-9);
  assert.equal(beta([1, 2, 3, 4, 5, 6], [2, 4, 6, 8, 10, 12], 5), 1);
  const bars = (closes: number[]) => closes.map((c, i) => bar(i, c, c, c, c));
  const snapshot = computeCorrelation(bars([1, 2, 3]), bars([2, 4, 6]), bars([3, 6, 9]), 1);
  assert.equal(snapshot.ts, 1);
  assert.ok(snapshot.btcChg1h > 0);
});

test('P-02: RSI, higherLows and btcReclaim', () => {
  const up = Array.from({ length: 20 }, (_, i) => 100 + i);
  const down = Array.from({ length: 20 }, (_, i) => 100 - i);
  assert.equal(last(rsi(up, 14)), 100);
  assert.equal(last(rsi(down, 14)), 0);

  const lows = [5, 1, 5, 2, 5, 3, 5];
  const bars = lows.map((low, i) => bar(i, low + 0.5, low + 1, low, low + 0.5));
  assert.equal(higherLows(bars, 7), 3);
  const reset = [...bars, bar(7, 2, 3, 2, 2)];
  assert.equal(higherLows(reset, 8), 0);

  const rising = Array.from({ length: 100 }, (_, i) => bar(i * 3_600_000, 100 + i, 101 + i, 99 + i, 100 + i));
  const snapshot = computeCorrelation(rising, rising, rising, 1);
  assert.equal(snapshot.btcAboveEma20_4h, true);
  assert.equal(snapshot.btcReclaim, true);
  const falling = Array.from({ length: 100 }, (_, i) => bar(i * 3_600_000, 100 - i, 101 - i, 99 - i, 100 - i));
  assert.equal(computeCorrelation(falling, falling, falling, 1).btcReclaim, false);
});

test('counterBeta flags a long against falling BTC', () => {
  const snapshot = { btcChg1h: -1, btcChg4h: -1, ethChg1h: -1, ethChg4h: -1, beta: 1, ts: 1 };
  assert.equal(counterBeta(snapshot, 1), true);
  assert.equal(counterBeta(snapshot, -1), false);
});

test('session calendar covers US, off-hours, weekend and holiday', () => {
  const us = Date.parse('2026-12-09T15:00:00Z');
  assert.equal(sessionAt(us).session, 'US');
  assert.equal(sessionAt(us).tradfiOpen, true);
  assert.equal(sessionAt(Date.parse('2026-12-09T22:00:00Z')).session, 'OFF');
  assert.equal(sessionAt(Date.parse('2026-12-12T15:00:00Z')).weekend, true);
  assert.equal(sessionAt(Date.parse('2026-12-25T15:00:00Z')).holiday, true);
  assert.equal(isTradFiOpen(Date.parse('2026-12-25T15:00:00Z')), false);
  const unknownYear = sessionAt(Date.parse('2027-12-09T15:00:00Z'));
  assert.equal(unknownYear.holidaysStale, true);
  assert.equal(unknownYear.tradfiOpen, false);
  assert.equal(new SessionCalendar().at(us).session, 'US');
  assert.equal(sessionStart(us), Date.UTC(2026, 11, 9, 0));
});
