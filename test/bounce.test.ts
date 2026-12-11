import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePlan } from '../src/rules/plan.js';
import { fundingBias } from '../src/collectors/derivatives.js';
import { basePack, EQUITY } from './helpers/pack.js';

const bouncePack = (patch?: (p: ReturnType<typeof basePack>) => void) => basePack((p) => {
  p.structure.atr1h = 0.5;
  p.structure.atr1hPct = 0.5;
  p.structure.swing6 = { low: 99.5, high: 101 };
  p.structure.rsi15 = 25;
  p.structure.higherLows = 3;
  p.context.btcReclaim = true;
  p.context.btcChg1h = 0.5;
  p.context.ethChg1h = 0.4;
  p.derivatives.funding!.fundingRate = 0.0001;
  patch?.(p);
});

const bounce = (pack = bouncePack(), hours = 8, side: 1 | -1 = 1, extra: Record<string, unknown> = {}) =>
  evaluatePlan({ pack, side, horizonHours: hours, equity: EQUITY, playbook: 'BOUNCE_RECLAIM', allowBounce: true, ...extra });

test('P-03: XRP-like exhaustion passes the bounce playbook', () => {
  const result = bounce();
  assert.equal(result.valid, true, result.reasons.join('; '));
  assert.equal(result.tier, 'FULL');
  assert.equal(result.plan?.playbook, 'BOUNCE_RECLAIM');
  assert.equal(result.plan?.tp1Ratio, 0.6);
  assert.ok((result.plan?.riskPct ?? 1) <= 0.75 + 1e-9);
  assert.ok((result.plan?.sl ?? 0) < (result.plan?.entry ?? 0));
  assert.ok(Math.abs((result.plan?.stopPct ?? 0) - 1.24) < 0.1);
});

test('P-03: bounce is off by default', () => {
  const result = evaluatePlan({ pack: bouncePack(), side: 1, horizonHours: 8, equity: EQUITY, playbook: 'BOUNCE_RECLAIM' });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.some((reason) => reason.includes('đang tắt')));
});

test('P-05: crowded funding blocks the bounce entry', () => {
  const result = bounce(bouncePack((p) => { p.derivatives.funding!.fundingRate = 0.001; }));
  assert.equal(result.valid, false);
  assert.ok(result.reasons.some((reason) => reason.startsWith('bounceFunding')));
});

test('P-05: funding bias is informational and matches the raw rate', () => {
  assert.equal(fundingBias(-0.00002), 'shortCrowded');
  assert.equal(fundingBias(0.0005), 'longCrowded');
  assert.equal(fundingBias(0.0001), 'neutral');
});

test('P-03: missing RSI / higher-lows / BTC reclaim blocks the bounce entry', () => {
  const noRsi = bounce(bouncePack((p) => { p.structure.rsi15 = 45; }));
  assert.equal(noRsi.valid, false);
  assert.ok(noRsi.reasons.some((reason) => reason.startsWith('bounceRsi')));

  const noLows = bounce(bouncePack((p) => { p.structure.higherLows = 1; }));
  assert.equal(noLows.valid, false);
  assert.ok(noLows.reasons.some((reason) => reason.startsWith('bounceLows')));

  const noBtc = bounce(bouncePack((p) => { p.context.btcReclaim = false; }));
  assert.equal(noBtc.valid, false);
  assert.ok(noBtc.reasons.some((reason) => reason.startsWith('bounceBtc')));
});

test('P-03: short side mirrors RSI and BTC conditions', () => {
  const pack = bouncePack((p) => {
    p.structure.swing6 = { low: 99, high: 100.5 };
    p.structure.rsi15 = 75;
    p.context.btcReclaim = false;
    p.context.btcChg1h = -0.5;
    p.context.ethChg1h = -0.4;
  });
  const result = bounce(pack, 8, -1);
  assert.equal(result.valid, true, result.reasons.join('; '));
  assert.equal(result.plan?.side, -1);
  assert.ok((result.plan?.sl ?? 0) > (result.plan?.entry ?? 0));
});

test('P-03: bounce 24h is rejected (only 4–12h)', () => {
  const result = bounce(bouncePack(), 24);
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
});

test('H-06: bounce 12h also enforces the funding cost gate', () => {
  // funding 0.029% is below the bounce crowded threshold (0.03%), but two
  // funding periods over a ~0.94% stop cost >0.05R and must still block.
  const pack = bouncePack((p) => {
    p.structure.atr1h = 0.4;
    p.structure.atr1hPct = 0.4;
    p.structure.swing6 = { low: 99.5, high: 101 };
    p.derivatives.funding!.fundingRate = 0.00029;
  });
  const result = bounce(pack, 12);
  assert.equal(result.valid, false, result.reasons.join('; '));
  assert.ok(result.reasons.some((reason) => reason.includes('fundingCostR')), result.reasons.join('; '));
  assert.equal(result.plan, null);
});

test('H-06: bounce 12h with moderate funding reduces size instead of blocking', () => {
  const pack = bouncePack((p) => {
    p.structure.atr1h = 0.4;
    p.structure.atr1hPct = 0.4;
    p.structure.swing6 = { low: 99.5, high: 101 };
    p.derivatives.funding!.fundingRate = 0.00012;
  });
  const result = bounce(pack, 12);
  assert.equal(result.valid, true, result.reasons.join('; '));
  assert.ok((result.plan?.fundingCostR ?? 0) > 0.02 && (result.plan?.fundingCostR ?? 0) <= 0.05);
  assert.ok(result.reasons.some((reason) => reason.includes('size ×')));
});
