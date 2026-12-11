import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamHub, type StreamEvent } from '../src/realtime.js';
import { AlertBus } from '../src/alerts.js';
import { KillSwitch } from '../src/execution/killSwitch.js';
import { PlanStore } from '../src/commands/planStore.js';
import { SlowClock } from '../src/slowClock.js';
import type { BinanceClient } from '../src/binance.js';
import type { PrivateClient, PositionRow } from '../src/exchange/private.js';
import type { Pool } from 'mysql2/promise';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const fakeDb = { execute: async () => [[]] } as unknown as Pool;

const position = (symbol: string, mark = 100): PositionRow => ({
  symbol, positionAmt: '1', entryPrice: '100', markPrice: String(mark),
  unRealizedProfit: '0', leverage: '5', marginType: 'isolated', liquidationPrice: '90'
});

const setup = () => {
  const prices = new Map([['BTCUSDT', 100], ['ETHUSDT', 200]]);
  let bookCalls = 0;
  let positionCalls = 0;
  const dataClient = {
    getBookTicker: async (symbol: string) => {
      bookCalls += 1;
      const price = prices.get(symbol);
      if (price === undefined) throw new Error('missing');
      return { symbol, bidPrice: String(price - 0.01), askPrice: String(price + 0.01), bidQty: '1', askQty: '1' };
    }
  } as unknown as BinanceClient;
  const privateClient = {
    getPositions: async () => {
      positionCalls += 1;
      return [position('BTCUSDT')];
    }
  } as unknown as PrivateClient;
  const alerts = new AlertBus(() => NOW, 0, fakeDb);
  const killSwitch = new KillSwitch();
  const slowClock = new SlowClock();
  const plans = new PlanStore(false, () => NOW);
  const hub = new StreamHub({
    dataClient,
    privateClient,
    plans,
    alerts,
    killSwitch,
    slowClock,
    tickMs: 1000,
    now: () => NOW,
    snapshotEvery: 100
  });
  const events: StreamEvent[] = [];
  hub.subscribe((event) => events.push(event));
  return { hub, events, prices, alerts, killSwitch, slowClock, bookCalls: () => bookCalls, positionCalls: () => positionCalls };
};

test('F-02: a tick emits a snapshot with watchlist, positions and sourceTs', async () => {
  const { hub, events } = setup();
  const result = await hub.tick();
  assert.equal(result.sent, 'snapshot');
  const snapshot = events.at(-1);
  assert.equal(snapshot?.type, 'snapshot');
  if (snapshot?.type !== 'snapshot') return;
  assert.equal(snapshot.data.watchlist.length, 2);
  assert.equal(snapshot.data.positions[0]?.symbol, 'BTCUSDT');
  assert.ok(snapshot.data.sourceTs.price > 0);
  assert.ok(snapshot.data.sourceTs.positions > 0);
});

test('F-02: an unchanged tick is a heartbeat, a changed price is a snapshot', async () => {
  const { hub, events, prices } = setup();
  await hub.tick();
  await hub.tick();
  assert.equal(events.at(-1)?.type, 'heartbeat');
  prices.set('BTCUSDT', 101);
  await hub.tick();
  assert.equal(events.at(-1)?.type, 'snapshot');
  const snapshot = events.at(-1);
  if (snapshot?.type === 'snapshot') {
    const btc = snapshot.data.watchlist.find((row) => row.symbol === 'BTCUSDT');
    assert.ok(btc && btc.last > 100.5);
  }
});

test('F-02: 60 ticks do not exceed the expected Binance call count', async () => {
  const { hub, bookCalls, positionCalls } = setup();
  for (let index = 0; index < 60; index += 1) await hub.tick();
  // 2 symbols * 60 ticks, plus one position read per tick.
  assert.ok(bookCalls() <= 120, `book calls ${bookCalls()}`);
  assert.ok(positionCalls() <= 60, `position calls ${positionCalls()}`);
});

test('F-02: kill switch does not stop the snapshot', async () => {
  const { hub, events, killSwitch } = setup();
  killSwitch.enable(true);
  await hub.tick();
  const snapshot = events.at(-1);
  assert.equal(snapshot?.type, 'snapshot');
  if (snapshot?.type === 'snapshot') assert.equal(snapshot.data.killSwitch.enabled, true);
});

test('F-02: tickMs is configurable and reflected in status', () => {
  const { hub } = setup();
  assert.equal(hub.status().tickMs, 1000);
});

test('F-02: no subscribers means no market fetch', async () => {
  const silent = new StreamHub({
    dataClient: { getBookTicker: async () => { throw new Error('must not be called'); } } as unknown as BinanceClient,
    plans: new PlanStore(false, () => NOW),
    alerts: new AlertBus(() => NOW, 0, fakeDb),
    killSwitch: new KillSwitch(),
    slowClock: new SlowClock(),
    now: () => NOW
  });
  const result = await silent.tick();
  assert.equal(result.sent, 'none');
  assert.equal(result.subscribers, 0);
});

test('F-02: a WS price feed removes per-tick REST bookTicker calls', async () => {
  let restCalls = 0;
  const prices = {
    get: (symbol: string) => ({ symbol, bid: 99, ask: 101, last: 100, ts: NOW }),
    watch: () => undefined
  };
  const hub = new StreamHub({
    dataClient: {
      getBookTicker: async () => {
        restCalls += 1;
        throw new Error('must not be called');
      }
    } as unknown as BinanceClient,
    plans: new PlanStore(false, () => NOW),
    alerts: new AlertBus(() => NOW, 0, fakeDb),
    killSwitch: new KillSwitch(),
    slowClock: new SlowClock(),
    prices,
    restFallbackMs: 3_000,
    now: () => NOW
  });
  const events: StreamEvent[] = [];
  hub.subscribe((event) => events.push(event));
  for (let index = 0; index < 10; index += 1) await hub.tick();
  assert.equal(restCalls, 0);
  const snapshot = events.at(-1);
  assert.equal(snapshot?.type, 'snapshot');
  if (snapshot?.type === 'snapshot') {
    assert.equal(snapshot.data.watchlist.length, 2);
    assert.equal(snapshot.data.watchlist[0]?.last, 100);
  }
});

test('F-02: alert bus keeps a small recent ring', async () => {
  const alerts = new AlertBus(() => NOW, 0, fakeDb);
  await alerts.raise({ severity: 'info', kind: 'A', message: 'a' });
  await alerts.raise({ severity: 'warn', kind: 'B', message: 'b' });
  assert.deepEqual(alerts.recentAlerts(1).map((alert) => alert.kind), ['B']);
});
