import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack } from './helpers/pack.js';
import { evaluatePlan, suggestHorizon } from '../src/rules/plan.js';
import { reachTargets } from '../src/rules/gates.js';
import { splitQty } from '../src/execution/filters.js';

const packWithStop = (stopPct: number) => basePack((pack) => {
  const atr = 1;
  pack.structure.atr1h = atr;
  pack.structure.atr1hPct = 1;
  const entry = pack.price.bid;
  const stop = entry * stopPct / 100;
  pack.structure.swing6 = { low: entry + 0.3 * atr - stop, high: 102 };
});

const pctFromEntry = (entry: number, level: number): number => Math.abs(level / entry - 1) * 100;

test('reach targets are capped by the measured move, never by a fixed 1R/2R', () => {
  // 2.5% stop on the 4h bucket: P75 1.69% (tp1Max 1.18%), P90 3.07%.
  const capped = reachTargets('crypto', '1-4h', 2.5, 4);
  assert.equal(capped.tp1Pct, 1.18);
  assert.equal(capped.tp2Pct, 3.07);
  assert.ok(Math.abs(capped.tp1R - 0.472) < 1e-3);
  assert.ok(capped.tp2R < 2, 'TP2 must not claim a 2R move the market does not make');

  // A tight stop keeps 1R/2R: the cap only binds when the stop is too wide.
  const tight = reachTargets('crypto', '1-4h', 0.5, 4);
  assert.equal(tight.tp1Pct, 0.5);
  assert.equal(tight.tp2Pct, 1);
  assert.equal(tight.tp1R, 1);
});

test('TP2 is never closer than TP1', () => {
  // stop 3% at 2h: tp1Max 0.83 -> TP1 0.83%, P90 2.13 -> TP2 2.13%
  const row = reachTargets('crypto', '2h', 3, 2);
  assert.ok(row.tp2Pct >= row.tp1Pct);
  assert.equal(row.tp1Pct, 0.83);
  assert.equal(row.tp2Pct, 2.13);
});

test('an accepted ticket keeps TP1 inside tp1Max and TP2 inside P90', () => {
  const pack = packWithStop(1);
  const result = evaluatePlan({ pack, side: 1, horizonHours: 4, equity: 4855 });
  assert.equal(result.valid, true);
  const plan = result.plan!;
  // stop 1% at 4h: tp1Max 1.18% -> 1R fits, P90 3.07% -> 2R fits.
  assert.ok(Math.abs(pctFromEntry(plan.entry, plan.tp1) - 1) < 0.02);
  assert.ok(Math.abs(pctFromEntry(plan.entry, plan.tp2) - 2) < 0.02);
  assert.equal(plan.tp1Ratio, 0.6, 'the closer TP1 carries the bigger share');
});

test('a stop too wide after the 8-24h pause returns NO_TRADE, never a ticket', () => {
  const pack = packWithStop(3.2);
  const result = evaluatePlan({
    pack, side: 1, horizonHours: 4, equity: 4855,
    relaxed: true, relaxedMinGates: 5, disabledBuckets: ['8-24h']
  });
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
});

test('splitQty defaults to 60/40 so the nearer target carries more size', () => {
  assert.deepEqual(splitQty(1000, 1), [600, 400]);
  assert.deepEqual(splitQty(1000, 1, 0.4), [400, 600]);
});

test('a paused horizon builds no ticket and is never suggested', () => {
  const pack = packWithStop(1);
  const disabled = evaluatePlan({
    pack, side: 1, horizonHours: 12, equity: 4855, disabledBuckets: ['8-24h']
  });
  assert.equal(disabled.valid, false);
  assert.equal(disabled.plan, null);
  assert.match(disabled.reasons.join(' | '), /HORIZON_DISABLED: 8-24h/);

  const allowed = evaluatePlan({ pack, side: 1, horizonHours: 8, equity: 4855, disabledBuckets: ['8-24h'] });
  assert.equal(allowed.valid, true);
  assert.equal(allowed.plan?.bucket, '4-8h');

  // A wide stop at 4h normally escalates to 12/24h; with that bucket paused the
  // suggestion must skip it instead of handing back a paused horizon.
  const suggestion = suggestHorizon('crypto', 2.5, 4, ['8-24h']);
  assert.ok(suggestion);
  assert.equal(suggestion!.bucket, '24-48h');
  assert.deepEqual(suggestHorizon('crypto', 2.5, 4), { hours: 24, bucket: '8-24h' });
});
