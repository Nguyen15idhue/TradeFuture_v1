import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, NOW } from './helpers/pack.js';
import { evaluatePlan } from '../src/rules/plan.js';
import { CommandService } from '../src/commands/service.js';
import { PlanStore } from '../src/commands/planStore.js';
import { config } from '../src/config.js';
import type { FactPackService } from '../src/factpack.js';
import type { UniverseService } from '../src/universe.js';
import type { UniverseScanner } from '../src/commands/scan.js';

/** 6/7 candidate: reach fails (TP > tp1Max) while RR still passes. */
const sixOfSeven = () => basePack((pack) => {
  pack.structure.swing6 = { low: 97.8, high: 102 };
  pack.structure.atr1h = 1;
  pack.structure.atr1hPct = 1;
});

test('strict mode refuses a 6/7 candidate whose reach gate fails', () => {
  const result = evaluatePlan({ pack: sixOfSeven(), side: 1, horizonHours: 8, equity: 4855 });
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
  assert.equal(result.forced, false);
  assert.ok(result.corePass >= 5);
  assert.ok(result.hardFails.some((gate) => gate.id === 'reach'));
});

test('relaxed mode moves a 6/7 8h candidate to 24h when its stop does not fit', () => {
  const result = evaluatePlan({ pack: sixOfSeven(), side: 1, horizonHours: 8, equity: 4855, relaxed: true, relaxedMinGates: 5 });
  assert.equal(result.valid, true);
  assert.ok(result.plan);
  assert.equal(result.plan?.horizonHours, 24);
  assert.equal(result.plan?.horizonAdjustedFrom, 8);
  assert.ok(result.plan!.riskPct >= 0.15);
  assert.ok(result.plan!.qty > 0);
  assert.equal(result.gates.find((gate) => gate.id === 'reach')?.pass, true);
  assert.equal(result.gates.find((gate) => gate.id === 'rr')?.pass, true);
  assert.match(result.reasons.join(' | '), /HORIZON_FIT: 8h → 24h/);
});

test('relaxed mode refuses a candidate whose stop has no horizon fit', () => {
  const pack = basePack((value) => {
    const atr = 1;
    value.structure.atr1h = atr;
    value.structure.atr1hPct = 1;
    const entry = value.price.bid;
    const stop = entry * 5 / 100;
    value.structure.swing6 = { low: entry + 0.3 * atr - stop, high: 102 };
    value.flow.taker3 = 0.4;
    value.context.btcChg1h = -1;
    value.context.ethChg1h = -1;
  });
  const result = evaluatePlan({ pack, side: 1, horizonHours: 8, equity: 4855, relaxed: true, relaxedMinGates: 5 });
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
  assert.equal(result.horizonSuggestion, null);
  assert.match(result.reasons.join(' | '), /HORIZON_FIT/);
});

test('relaxed mode floors risk at 0.15% instead of blocking on drawdown', () => {
  const result = evaluatePlan({
    pack: sixOfSeven(),
    side: 1,
    horizonHours: 8,
    equity: 4855,
    drawdownPct: 10,
    relaxed: true,
    relaxedMinGates: 5
  });
  assert.equal(result.valid, true);
  assert.ok(result.plan);
  assert.ok(result.plan!.riskPct >= 0.15);
  assert.match(result.reasons.join(' | '), /FORCED_RISK_FLOOR/);
});

const makeService = (aiReview: Parameters<typeof CommandService.prototype.constructor>[0]['aiReview']) => {
  const pack = basePack();
  return new CommandService({
    universe: {} as unknown as UniverseService,
    factPack: { build: async () => pack } as unknown as FactPackService,
    plans: new PlanStore(false, () => NOW),
    scanner: { scan: async () => [] } as unknown as UniverseScanner,
    privateClient: null,
    equity: 4855,
    aiReview
  });
};

const veto = async () => ({ decision: { verdict: 'VETO', reasons: ['test veto'], requiresConfirm: false } });

test('relaxed mode keeps a plan when the AI vetoes (advisory)', async () => {
  const mutable = config as unknown as { relaxedTrades: boolean };
  const original = mutable.relaxedTrades;
  mutable.relaxedTrades = true;
  try {
    const created = await makeService(veto).execute('/plan BTCUSDT 8 long');
    assert.equal(created.ok, true);
    assert.equal((created.data as { aiVerdict?: string }).aiVerdict, 'VETO+ADVISORY');
  } finally {
    mutable.relaxedTrades = original;
  }
});

test('strict mode still blocks a vetoed plan', async () => {
  const mutable = config as unknown as { relaxedTrades: boolean };
  const original = mutable.relaxedTrades;
  mutable.relaxedTrades = false;
  try {
    const created = await makeService(veto).execute('/plan BTCUSDT 8 long');
    assert.equal(created.ok, false);
    assert.equal(created.code, 'AI_NOT_APPROVED');
  } finally {
    mutable.relaxedTrades = original;
  }
});
