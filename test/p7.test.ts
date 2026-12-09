import test from 'node:test';
import assert from 'node:assert/strict';
import { Journal } from '../src/journal.js';
import { computeMetrics, groupMetrics, tradesFromJournal, filterTrades } from '../src/analytics/metrics.js';
import { calibrate, volBucket } from '../src/analytics/calibration.js';

const NOW = Date.parse('2026-12-09T00:00:00Z');

const makeJournal = () => new Journal(null, () => NOW);

test('journal is append-only, ordered and exportable', async () => {
  const journal = makeJournal();
  const first = await journal.append('plan_created', { symbol: 'BTCUSDT', n: 1 }, 'pln_1');
  const second = await journal.append('trade_closed', { symbol: 'ETHUSDT', r: 1 }, 'pln_2');
  assert.ok(second.id > first.id);
  assert.equal((await journal.list({ kind: 'plan_created' })).length, 1);
  assert.equal((await journal.list({ symbol: 'ETHUSDT' })).length, 1);
  const csv = journal.exportCsv(await journal.list());
  assert.ok(csv.startsWith('id,ts,env,kind,refId,payload'));
  assert.ok(csv.includes('plan_created'));
  const json = JSON.parse(journal.exportJson(await journal.list()));
  assert.equal(json.length, 2);
});

test('journal keeps an entry in memory when the DB write fails', async () => {
  const failingDb = { execute: async () => { throw new Error('db down'); }, query: async () => [[]] } as any;
  const journal = new Journal(failingDb, () => NOW);
  const entry = await journal.append('trade_closed', { symbol: 'BTCUSDT', r: -1 });
  assert.ok(entry.id > 0);
  assert.equal((await journal.list({ kind: 'trade_closed' })).length, 1);
});

test('journal CSV escapes quotes', async () => {
  const journal = makeJournal();
  await journal.append('note', { text: 'he said "go"' });
  const csv = journal.exportCsv(await journal.list());
  assert.ok(csv.includes('he said') && csv.includes('go'));
});

test('metrics match raw trades', () => {
  const trades = [
    { ts: 1, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: 1, tp1Hit: true, reason: 'TP2', slippagePct: 0.1, atrPct: 1 },
    { ts: 2, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: -1, tp1Hit: false, reason: 'SL', slippagePct: 0.2, atrPct: 1 },
    { ts: 3, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: 2, tp1Hit: true, reason: 'TP2', slippagePct: 0.1, atrPct: 1 },
    { ts: 4, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: -0.5, tp1Hit: true, reason: 'TIME_STOP', slippagePct: 0.3, atrPct: 1 }
  ];
  const metrics = computeMetrics(trades);
  assert.equal(metrics.n, 4);
  assert.equal(metrics.winRate, 0.5);
  assert.ok(Math.abs(metrics.avgR - 0.375) < 1e-9);
  assert.ok(Math.abs(metrics.pf - 2) < 1e-9);
  assert.ok(Math.abs(metrics.maxDD - 1) < 1e-9);
  assert.equal(metrics.tp1HitRate, 0.75);
  assert.equal(metrics.slRate, 0.25);
});

test('metrics group and filter by class/horizon', () => {
  const trades = tradesFromJournal([
    { id: 1, ts: 1, env: 'demo', kind: 'trade_closed', payload: { symbol: 'BTCUSDT', class: 'crypto', playbook: 'P', horizon: '4-8h', r: 1, tp1Hit: true, reason: 'TP2', atrPct: 1 } },
    { id: 2, ts: 2, env: 'demo', kind: 'trade_closed', payload: { symbol: 'INTCUSDT', class: 'tradfi', playbook: 'P', horizon: '8-24h', r: -1, tp1Hit: false, reason: 'SL', atrPct: 1 } }
  ]);
  assert.equal(filterTrades(trades, { class: 'crypto' }).length, 1);
  assert.equal(filterTrades(trades, { horizon: '8-24h' }).length, 1);
  assert.equal(groupMetrics(trades, (trade) => trade.class).length, 2);
});

test('calibration keeps cells alive when sample or TP1 hit is sufficient', () => {
  const make = (count: number, tp1: boolean) => Array.from({ length: count }, (_, i) => ({
    ts: i,
    symbol: 'BTCUSDT',
    class: 'crypto' as const,
    playbook: 'TREND',
    horizon: '4-8h',
    r: tp1 ? 1 : -1,
    tp1Hit: tp1,
    reason: tp1 ? 'TP2' : 'SL',
    slippagePct: 0,
    atrPct: 1
  }));
  const small = calibrate(make(29, false), { minTrades: 30, minTp1Hit: 0.3 });
  assert.equal(small.cells[0]?.disabled, false);
  const good = calibrate(make(30, true), { minTrades: 30, minTp1Hit: 0.3 });
  assert.equal(good.cells[0]?.disabled, false);
  assert.equal(good.alerts.length, 0);
});

test('calibration splits volatile cells into separate buckets', () => {
  const trades = [
    { ts: 1, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: 1, tp1Hit: true, reason: 'TP2', slippagePct: 0, atrPct: 0.5 },
    { ts: 2, symbol: 'BTCUSDT', class: 'crypto' as const, playbook: 'P', horizon: '4-8h', r: 1, tp1Hit: true, reason: 'TP2', slippagePct: 0, atrPct: 3 }
  ];
  assert.equal(calibrate(trades).cells.length, 2);
});

test('calibration disables a cell with low TP1 hit', () => {
  const trades = Array.from({ length: 30 }, (_, i) => ({
    ts: i,
    symbol: 'BTCUSDT',
    class: 'crypto' as const,
    playbook: 'TREND_PULLBACK',
    horizon: '4-8h',
    r: i < 6 ? 1 : -1,
    tp1Hit: i < 6,
    reason: i < 6 ? 'TP2' : 'SL',
    slippagePct: 0,
    atrPct: 1
  }));
  const result = calibrate(trades, { minTrades: 30, minTp1Hit: 0.3 });
  assert.equal(result.cells.length, 1);
  assert.equal(result.cells[0]?.disabled, true);
  assert.equal(result.alerts.length, 1);
  assert.equal(volBucket(0.5), 'low');
  assert.equal(volBucket(1), 'normal');
  assert.equal(volBucket(3), 'high');
});
