import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSweep, type SweepEvent } from '../src/execution/detector.js';
import { classifyEvent } from '../src/execution/classifier.js';
import type { Bar } from '../src/collectors/klines.js';

const bar = (t: number, o: number, h: number, l: number, c: number, v = 10): Bar => ({
  t, closeTime: t + 899_999, o, h, l, c, v, qv: v * c, trades: 1, takerBuyBase: 0, takerBuyQuote: v * c * 0.6
});

const longEvent = (overrides: Partial<SweepEvent> = {}): SweepEvent => ({
  symbol: 'XRPUSDT', side: 1, ts: 1, wickAtr: 0.5, wickRatio: 0.7, closePosition: 0.8,
  volumeRatio: 2, taker15: 0.6, cvdDelta: 5, oiDeltaPct: -1, reclaim: true,
  marketWide: false, newsId: null, ...overrides
});

test('C-02: a long wick below swing that reclaims is detected', () => {
  const bars = Array.from({ length: 20 }, (_, i) => bar(i * 900_000, 100, 101, 99.5, 100.5));
  bars.push(bar(20 * 900_000, 100, 101, 98, 100.5, 20));
  const event = detectSweep({
    symbol: 'XRPUSDT', side: 1, bars15: bars, atr1h: 1, swingLow: 99, swingHigh: 101,
    volumeAvg20: 10, taker15: 0.6, cvdDelta: 5, oiDeltaPct: -1, btcWick: true, newsId: 'n1'
  });
  assert.ok(event);
  assert.equal(event?.marketWide, true);
  assert.equal(event?.newsId, 'n1');
  assert.ok((event?.wickAtr ?? 0) >= 0.3);
});

test('C-02: a wick smaller than 0.3 ATR is ignored', () => {
  const bars = [bar(0, 100, 101, 99.8, 100.5), bar(900_000, 100, 101, 99.2, 100.5, 20)];
  const event = detectSweep({
    symbol: 'XRPUSDT', side: 1, bars15: bars, atr1h: 1, swingLow: 99, swingHigh: 101,
    volumeAvg20: 10, taker15: 0.6, cvdDelta: 5, oiDeltaPct: -1, btcWick: false, newsId: null
  });
  assert.equal(event, null);
});

test('C-02: short side mirrors the sweep rule', () => {
  const bars = [bar(0, 100, 100.5, 99, 99.5), bar(900_000, 100, 102, 99, 99.5, 20)];
  const event = detectSweep({
    symbol: 'XRPUSDT', side: -1, bars15: bars, atr1h: 1, swingLow: 99, swingHigh: 101,
    volumeAvg20: 10, taker15: 0.4, cvdDelta: -5, oiDeltaPct: 1, btcWick: false, newsId: null
  });
  assert.ok(event);
  assert.equal(event?.side, -1);
});

test('C-03: reclaim without structure break is SWEEP_RECLAIM', () => {
  const bars15 = [bar(0, 100, 101, 99.2, 100.5), bar(900_000, 100, 101, 99.1, 100.5)];
  const bars1h = [bar(0, 100, 101, 99.5, 100.5)];
  const result = classifyEvent({
    event: longEvent(), bars15, bars1h, swingLow: 99, swingHigh: 101,
    flow3: 0.6, btcChg1h: 0.1, beta: 1, newsId: null, newsKnown: true, btcKnown: true
  });
  assert.equal(result.classification, 'SWEEP_RECLAIM');
  assert.equal(result.confirmations, 0);
});

test('C-03: 4/4 adverse + debounce is REVERSAL_CONFIRMED', () => {
  const bars15 = [bar(0, 100, 101, 98.5, 98.8), bar(900_000, 100, 101, 98.4, 98.6)];
  const bars1h = [bar(0, 100, 101, 98.2, 98.4)];
  const result = classifyEvent({
    event: longEvent({ reclaim: false }), bars15, bars1h, swingLow: 99, swingHigh: 101,
    flow3: 0.4, btcChg1h: -1, beta: 1.2, newsId: 'n1', newsKnown: true, btcKnown: true
  });
  assert.equal(result.classification, 'REVERSAL_CONFIRMED');
  assert.equal(result.confirmations, 4);
});

test('C-03: 2/4 is MIXED and 0/4 with no reclaim is NOISE', () => {
  const bars15 = [bar(0, 100, 101, 98.5, 98.8), bar(900_000, 100, 101, 98.4, 98.6)];
  const bars1h = [bar(0, 100, 101, 98.2, 98.4)];
  const mixed = classifyEvent({
    event: longEvent({ reclaim: false }), bars15, bars1h, swingLow: 99, swingHigh: 101,
    flow3: 0.4, btcChg1h: 0.1, beta: 1, newsId: null, newsKnown: true, btcKnown: true
  });
  assert.equal(mixed.classification, 'MIXED');
  assert.equal(mixed.confirmations, 2);

  const noise = classifyEvent({
    event: longEvent({ reclaim: false }), bars15, bars1h: [bar(0, 100, 101, 99.5, 100.5)],
    swingLow: 99, swingHigh: 101, flow3: 0.6, btcChg1h: 0.1, beta: 1,
    newsId: null, newsKnown: true, btcKnown: true
  });
  assert.equal(noise.classification, 'NOISE');
});

test('C-03: missing BTC/news is DATA_UNKNOWN and never an action', () => {
  const result = classifyEvent({
    event: longEvent(), bars15: [bar(0, 100, 101, 99, 100.5), bar(900_000, 100, 101, 99, 100.5)],
    bars1h: [bar(0, 100, 101, 99, 100.5)], swingLow: 99, swingHigh: 101,
    flow3: 0.6, btcChg1h: 0, beta: null, newsId: null, newsKnown: false, btcKnown: false
  });
  assert.equal(result.classification, 'DATA_UNKNOWN');
  assert.equal(result.confirmations, 0);
});
