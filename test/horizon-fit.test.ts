import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, NOW } from './helpers/pack.js';
import { evaluatePlan } from '../src/rules/plan.js';
import { checkpointHours } from '../src/execution/exits.js';

const HORIZONS = [2, 4, 8, 12, 24, 48];
const STOPS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** Build a long setup whose structural stop is exactly stopPct. */
const packWithStop = (stopPct: number) => basePack((pack) => {
  const atr = 1;
  pack.structure.atr1h = atr;
  pack.structure.atr1hPct = 1;
  const entry = pack.price.bid; // 99.99
  const stop = entry * stopPct / 100;
  pack.structure.swing6 = { low: entry + 0.3 * atr - stop, high: 102 };
});

test('horizon-fit matrix: every returned ticket passes reach/rr and uses its own time stop', () => {
  for (const stopPct of STOPS) {
    const pack = packWithStop(stopPct);
    for (const hours of HORIZONS) {
      const result = evaluatePlan({
        pack,
        side: 1,
        horizonHours: hours,
        equity: 4855,
        relaxed: true,
        relaxedMinGates: 5
      });
      if (!result.valid) {
        assert.equal(result.plan, null, `${stopPct}% ${hours}h: invalid must have no ticket`);
        continue;
      }
      const plan = result.plan!;
      assert.ok(plan.horizonHours >= hours, `${stopPct}% ${hours}h: horizon must not shrink`);
      assert.equal(plan.timeStop, pack.ts + plan.horizonHours * 3_600_000);
      assert.equal(result.gates.find((gate) => gate.id === 'reach')?.pass, true, `${stopPct}% ${hours}h: reach must pass`);
      assert.equal(result.gates.find((gate) => gate.id === 'rr')?.pass, true, `${stopPct}% ${hours}h: rr must pass`);
      if (plan.horizonHours !== hours) {
        assert.equal(plan.horizonAdjustedFrom, hours);
      }
      assert.equal(
        checkpointHours(plan),
        Math.min(plan.horizonHours, Math.max(3, plan.horizonHours * 0.25))
      );
    }
  }
});

test('a 2.5% stop requested at 4h is moved to 24h', () => {
  const result = evaluatePlan({ pack: packWithStop(2.5), side: 1, horizonHours: 4, equity: 4855, relaxed: true });
  assert.equal(result.valid, true);
  assert.equal(result.plan?.horizonHours, 24);
  assert.equal(result.plan?.horizonAdjustedFrom, 4);
  assert.match(result.reasons.join(' | '), /HORIZON_FIT: 4h → 24h/);
});

test('a 1.5% stop requested at 4h is moved to 8h', () => {
  const result = evaluatePlan({ pack: packWithStop(1.5), side: 1, horizonHours: 4, equity: 4855, relaxed: true });
  assert.equal(result.valid, true);
  assert.equal(result.plan?.horizonHours, 8);
  assert.equal(result.plan?.horizonAdjustedFrom, 4);
});

test('a stop too wide for 48h returns NO_TRADE, never a ticket', () => {
  const result = evaluatePlan({ pack: packWithStop(5), side: 1, horizonHours: 48, equity: 4855, relaxed: true });
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
  assert.equal(result.horizonSuggestion, null);
  assert.match(result.reasons.join(' | '), /HORIZON_FIT/);
});

test('checkpoint scales with horizon but never exceeds the time stop', () => {
  const base = evaluatePlan({ pack: packWithStop(1), side: 1, horizonHours: 4, equity: 4855 }).plan!;
  assert.equal(checkpointHours(base), 3);
  assert.equal(checkpointHours({ ...base, horizonHours: 24 }), 6);
  assert.equal(checkpointHours({ ...base, horizonHours: 48 }), 12);
  assert.equal(checkpointHours({ ...base, horizonHours: 2 }), 2);
  assert.equal(checkpointHours({ ...base, horizonHours: 12 }), 3);
});

test('the 48h matrix row uses a 12h checkpoint', () => {
  const result = evaluatePlan({ pack: packWithStop(1), side: 1, horizonHours: 48, equity: 4855, relaxed: true });
  assert.equal(result.valid, true);
  assert.equal(result.plan?.horizonHours, 48);
  assert.equal(checkpointHours(result.plan!), 12);
  assert.equal(result.plan?.timeStop, NOW + 48 * 3_600_000);
});
