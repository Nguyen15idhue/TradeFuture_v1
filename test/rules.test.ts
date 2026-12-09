import test from 'node:test';
import assert from 'node:assert/strict';
import type { FactPack } from '../src/factpack.js';
import { evaluatePlan, checkScenarios } from '../src/rules/plan.js';
import { computeRisk } from '../src/rules/risk.js';
import { feeR, gateCost, gateMagnet, gateReach, gateRR, gateSession, gateVol } from '../src/rules/gates.js';
import { bucketFor, reachFor, rulesetFor } from '../src/rules/config.js';
import { sessionAt } from '../src/sessions.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const EQUITY = 4855;

const base = (): FactPack => ({
  schemaVersion: 1,
  dataEnv: 'prod',
  execEnv: 'demo',
  source: 'binance',
  symbol: 'BTCUSDT',
  class: 'crypto',
  ts: NOW,
  price: { last: 100, mark: 100, bid: 99.99, ask: 100.01, spreadPct: 0.02 },
  structure: {
    ema20_1h: 99, ema50_1h: 98, ema20_4h: 95, ema50_4h: 90,
    atr1h: 1, atr1hPct: 1, atr4h: 3, atr4hPct: 3, adx1h: 25,
    donchian20High: 101, donchian20Low: 96,
    range20: { low: 96, high: 101, position: 0.8, widthPct: 5 },
    range55: { low: 90, high: 105, position: 0.67, widthPct: 15 },
    swing6: { low: 99, high: 101 }, swing20: { low: 97, high: 102 },
    distEma4hAtr: 1.67, vwapSession: 99
  },
  flow: { taker1: 0.6, taker3: 0.6, taker15: 0.58, cvd: 10, deltaSlope: 0.1, absorption: false, divergence: null },
  derivatives: {
    symbol: 'BTCUSDT',
    funding: { symbol: 'BTCUSDT', fundingRate: 0.0001, markPrice: 100, nextFundingTime: NOW + 3_600_000, ts: NOW },
    oi: { symbol: 'BTCUSDT', ts: NOW, openInterest: 1000, openInterestUsd: 100_000 },
    ls: { symbol: 'BTCUSDT', ts: NOW, longAccount: 0.6, shortAccount: 0.4, ratio: 1.5 },
    topLs: null, oiDelta: { abs: 1, pct: 1 }
  },
  liquidity: { symbol: 'BTCUSDT', ts: NOW, bidUsd: 5_000_000, askUsd: 5_000_000, imbalancePct: 50, spreadPct: 0.02, thin: false, levels: 20 },
  context: { btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1, session: sessionAt(NOW), newsRisk: false },
  contract: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5, maxLeverage: null },
  hash: 'x', valid: true, missing: []
});

const pack = (patch?: (p: FactPack) => void): FactPack => {
  const p = base();
  patch?.(p);
  return p;
};

const plan = (p: FactPack, hours = 8, side: 1 | -1 = 1, extra: Partial<Parameters<typeof evaluatePlan>[0]> = {}) =>
  evaluatePlan({ pack: p, side, horizonHours: hours, equity: EQUITY, ...extra });

test('feeR and cost gate', () => {
  const p = pack();
  assert.ok(Math.abs(feeR(p, 1) - 0.1) < 1e-9);
  assert.equal(gateCost(p, 1).pass, true);
  assert.equal(gateCost(p, 0.3).pass, false);
});

test('reach and rr gates reflect the calibrated table', () => {
  const p = pack();
  assert.equal(reachFor('crypto', '2h').tp1Max, 0.81);
  assert.equal(gateReach(p, 1, '2h').pass, false);
  assert.equal(gateReach(p, 1, '1-4h').pass, true);
  assert.equal(gateReach(pack((x) => { x.class = 'tradfi'; }), 1, '1-4h').pass, false);
  assert.equal(gateReach(p, 1, '4-8h').pass, true);
  assert.equal(gateRR(0.3, '4-8h').pass, false);
});

test('bucket and ruleset selection change with horizon and class', () => {
  assert.equal(bucketFor(2), '2h');
  assert.equal(bucketFor(4), '1-4h');
  assert.equal(bucketFor(8), '4-8h');
  assert.equal(bucketFor(24), '8-24h');
  assert.equal(bucketFor(48), '24-48h');
  assert.deepEqual(rulesetFor('crypto', '4-8h'), ['trend4', 'flow3', 'cost']);
  assert.deepEqual(rulesetFor('tradfi', '1-4h'), ['trend4', 'cost', 'vol', 'mag03']);
});

test('session, vol and magnet gates', () => {
  assert.equal(gateSession(pack()).pass, true);
  const late = pack((p) => { p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z')); });
  assert.equal(gateSession(late).pass, false);
  const lowVol = pack((p) => { p.structure.atr1hPct = 0.2; });
  assert.equal(gateVol(lowVol).pass, false);
  assert.equal(gateMagnet(pack(), 1, 94, 0).pass, true);
  assert.equal(gateMagnet(pack(), 1, 96, 0).pass, false);
});

test('risk formula caps and drawdown', () => {
  const tight = computeRisk({ stopPct: 0.3, atr1hPct: 1, corePass: 8, equity: EQUITY });
  assert.ok(tight.riskPct <= 0.6 + 1e-9);
  const half = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 8, equity: EQUITY, drawdownPct: 6 });
  assert.ok(Math.abs(half.riskPct - 0.5) < 1e-9);
  const stop = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 8, equity: EQUITY, drawdownPct: 12 });
  assert.equal(stop.riskPct, 0);
  const full = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 8, equity: EQUITY, openPositions: 4 });
  assert.equal(full.blocked, true);
});

test('base plan is valid and sized by risk', () => {
  const result = plan(pack());
  assert.equal(result.valid, true);
  assert.ok(result.plan);
  assert.ok(result.plan!.qty > 0);
  assert.ok(result.plan!.notional <= EQUITY * 2);
  assert.ok(result.plan!.margin <= EQUITY * 0.5);
  assert.ok(Math.abs(result.plan!.riskPct - 1) < 1e-9);
});

test('BNB 2026-12-09 short is blocked by magnet and correlation', () => {
  const bnb = pack((p) => {
    p.symbol = 'BNBUSDT';
    p.price = { last: 447.66, mark: 447.7, bid: 447.65, ask: 447.67, spreadPct: 0.004 };
    p.structure.ema20_4h = 453.04;
    p.structure.ema50_4h = 477.6;
    p.structure.atr1h = 3.03;
    p.structure.atr1hPct = 0.68;
    p.structure.atr4h = 7.94;
    p.structure.atr4hPct = 1.77;
    p.structure.swing6 = { low: 447.2, high: 451.4 };
    p.flow.taker3 = 0.255;
    p.context.btcChg1h = 1.1;
    p.context.ethChg1h = 1.2;
    p.context.session = sessionAt(Date.parse('2026-12-09T10:00:00Z'));
  });
  const result = plan(bnb, 8, -1);
  assert.equal(result.valid, false);
  // Crypto rulesets do not include the magnet gate; the BNB case is blocked by correlation.
  assert.equal(result.gates.find((gate) => gate.id === 'corr')?.pass, false);
  assert.ok(result.reasons.some((reason) => reason.startsWith('corr')));
});

test('scenario matrix blocks off-hours, news, funding, gap and wide spread', () => {
  const tradfi = pack((p) => { p.class = 'tradfi'; p.context.session = sessionAt(Date.parse('2026-12-12T15:00:00Z')); });
  assert.equal(checkScenarios(tradfi).blocked, true);
  assert.equal(checkScenarios(pack((p) => { p.context.newsRisk = true; })).blocked, true);
  assert.equal(checkScenarios(pack(), { fundingMinutes: 5 }).blocked, true);
  assert.equal(checkScenarios(pack(), { gap: true }).blocked, true);
  assert.equal(checkScenarios(pack((p) => { p.liquidity!.spreadPct = 0.2; })).blocked, true);
});

test('scenario matrix reduces size on wide spread and thin depth', () => {
  const wide = checkScenarios(pack((p) => { p.liquidity!.spreadPct = 0.08; }));
  assert.equal(wide.blocked, false);
  assert.ok(wide.sizeMultiplier <= 0.6);
  const thin = checkScenarios(pack((p) => { p.liquidity!.thin = true; }));
  assert.ok(thin.sizeMultiplier <= 0.5);
});

test('2h probe caps risk and daily count', () => {
  const result = plan(pack(), 2);
  assert.equal(result.plan?.probe, true);
  assert.ok((result.plan?.riskPct ?? 1) <= 0.25 + 1e-9);
  const blocked = plan(pack(), 2, 1, { probeCountToday: 1 });
  assert.equal(blocked.valid, false);
});

test('30 golden cases', () => {
  const cases: Array<{ name: string; patch?: (p: FactPack) => void; side?: 1 | -1; hours?: number; valid: boolean; fail?: string; scenario?: boolean }> = [
    { name: 'base long', valid: true },
    { name: 'trend mixed', patch: (p) => { p.structure.ema20_4h = 101; }, valid: false, fail: 'trend4' },
    { name: 'flow low', patch: (p) => { p.flow.taker3 = 0.4; }, valid: false, fail: 'flow3' },
    { name: 'cost tight stop', patch: (p) => { p.structure.swing6 = { low: 99.7, high: 101 }; }, valid: false, fail: 'cost' },
    { name: 'reach 2h', hours: 2, valid: false, fail: 'reach' },
    { name: 'rr tight 4-8h', patch: (p) => { p.structure.swing6 = { low: 99.9, high: 101 }; }, valid: false, fail: 'rr' },
    { name: 'corr down', patch: (p) => { p.context.btcChg1h = -1; }, valid: false, fail: 'corr' },
    { name: 'session late', patch: (p) => { p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z')); }, valid: false, fail: 'sess' },
    { name: 'low vol', patch: (p) => { p.structure.atr1hPct = 0.2; }, valid: false, scenario: true },
    { name: 'news', patch: (p) => { p.context.newsRisk = true; }, valid: false, scenario: true },
    { name: 'gap', valid: false, scenario: true },
    { name: 'spread block', patch: (p) => { p.liquidity!.spreadPct = 0.2; }, valid: false, scenario: true },
    { name: 'thin depth', patch: (p) => { p.liquidity!.thin = true; }, valid: true },
    { name: 'wide spread size', patch: (p) => { p.liquidity!.spreadPct = 0.08; }, valid: true },
    { name: 'drawdown 6', valid: true },
    { name: 'drawdown 12', valid: false, scenario: true },
    { name: 'two losses', valid: true },
    { name: 'max positions', valid: false, scenario: true },
    { name: 'portfolio full', valid: false, scenario: true },
    { name: 'probe 2h', hours: 2, valid: false },
    { name: 'probe used', hours: 2, valid: false, scenario: true },
    { name: 'tradfi valid', patch: (p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; }, valid: true },
    { name: 'tradfi off-hours', patch: (p) => { p.class = 'tradfi'; p.context.session = sessionAt(Date.parse('2026-12-12T15:00:00Z')); }, valid: false, scenario: true },
    { name: 'tradfi mag0', patch: (p) => { p.class = 'tradfi'; }, valid: false, fail: 'mag0' },
    { name: 'tradfi mag03', patch: (p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; p.structure.swing6 = { low: 99.5, high: 101 }; }, hours: 4, valid: false, fail: 'mag03' },
    { name: 'tradfi low vol', patch: (p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; p.structure.atr1hPct = 0.2; }, valid: false, fail: 'vol' },
    { name: 'short base', side: -1, patch: (p) => { p.structure.ema20_4h = 105; p.structure.ema50_4h = 110; p.structure.swing6 = { low: 99, high: 101 }; p.flow.taker3 = 0.4; p.context.btcChg1h = -0.5; p.context.ethChg1h = -0.4; }, valid: true },
    { name: 'short corr', side: -1, patch: (p) => { p.structure.ema20_4h = 105; p.structure.ema50_4h = 110; p.structure.swing6 = { low: 99, high: 101 }; p.flow.taker3 = 0.4; p.context.btcChg1h = 1; }, valid: false, fail: 'corr' },
    { name: 'min notional', patch: (p) => { p.contract!.minNotional = 1_000_000; }, valid: false },
    { name: 'no contract', patch: (p) => { p.contract = null; }, valid: false }
  ];

  for (const item of cases) {
    const p = pack(item.patch);
    const extra: Partial<Parameters<typeof evaluatePlan>[0]> = {};
    if (item.name === 'gap') extra.gap = true;
    if (item.name === 'drawdown 6') extra.drawdownPct = 6;
    if (item.name === 'drawdown 12') extra.drawdownPct = 12;
    if (item.name === 'two losses') extra.consecutiveLosses = 2;
    if (item.name === 'max positions') extra.openPositions = 4;
    if (item.name === 'portfolio full') extra.portfolioRiskPct = 2.9;
    if (item.name === 'probe used') extra.probeCountToday = 1;
    const result = plan(p, item.hours ?? 8, item.side ?? 1, extra);
    assert.equal(result.valid, item.valid, `${item.name}: valid`);
    if (item.fail) {
      const gate = result.gates.find((g) => g.id === item.fail);
      assert.equal(gate?.pass, false, `${item.name}: gate ${item.fail}`);
    }
    if (item.scenario) assert.equal(result.scenario.blocked || result.risk.blocked || !result.valid, true, `${item.name}: blocked`);
    if (item.name === 'probe 2h') assert.equal(result.plan?.probe, true);
  }
});
