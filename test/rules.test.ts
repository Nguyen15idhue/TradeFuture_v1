import test from 'node:test';
import assert from 'node:assert/strict';
import type { FactPack } from '../src/factpack.js';
import { evaluatePlan, checkScenarios } from '../src/rules/plan.js';
import { computeRisk } from '../src/rules/risk.js';
import { feeR, gateCost, gateMagnet, gateReach, gateRR, gateSession, gateVol, gateTrend, GATE_CLASS, gateClass } from '../src/rules/gates.js';
import { bucketFor, reachFor, reachKeyForHours, rulesetFor } from '../src/rules/config.js';
import { checkEnvGuard, FILTER_TTL_MS } from '../src/rules/envguard.js';
import { sessionAt } from '../src/sessions.js';
import type { UniverseEntry } from '../src/universe.js';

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
    rsi15: 25, higherLows: 3,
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
  context: { btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1, session: sessionAt(NOW), newsRisk: false, news: [], newsStatus: 'ok', btcReclaim: true, market: { btcLast: 100, ethLast: 200, btcChg1h: 0.5, btcChg4h: 1, ethChg1h: 0.4, ethChg4h: 0.8, beta: 1, breadth: { at: NOW, hours: 8, scanned: 10, upPct: 60, passPct: 20, pass6Pct: 20, pass7Pct: 10 } }, recentJournal: [], asOf: { price: NOW, depth: NOW, funding: NOW, oi: NOW } },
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

const execEntry = (symbol: string, baseAsset: string, contractType: 'PERPETUAL' | 'TRADIFI_PERPETUAL' = 'PERPETUAL'): UniverseEntry => ({
  symbol, baseAsset, contractType, status: 'TRADING', quoteAsset: 'USDT', onboardDate: NOW - 100 * 86_400_000,
  filters: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0.01, maxPrice: 1e9, minNotional: 5 },
  filtersHash: 'h', maxLeverage: null, qv24h: 100_000_000, lastPrice: 100, changePct: 1
});

test('feeR and cost gate', () => {
  const p = pack();
  assert.ok(Math.abs(feeR(p, 1) - 0.1) < 1e-9);
  assert.equal(gateCost(p, 1).pass, true);
  assert.equal(gateCost(p, 0.3).pass, false);
});

test('reach and rr gates reflect the calibrated table', () => {
  const p = pack();
  assert.equal(reachFor('crypto', '2h').tp1Max, 0.83);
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

test('trend4 requires 4h and 1h alignment', () => {
  const mixed = pack((p) => { p.structure.ema20_1h = 99; p.structure.ema50_1h = 101; });
  assert.equal(gateTrend(mixed, 1).pass, false);
  const aligned = pack((p) => { p.structure.ema20_1h = 99.5; p.structure.ema50_1h = 98.5; });
  assert.equal(gateTrend(aligned, 1).pass, true);
});

test('maker entry uses bid for long and ask for short', () => {
  const long = plan(pack()).plan;
  assert.equal(long?.entry, 99.99);
  const shortPack = pack((p) => {
    p.structure.ema20_4h = 105; p.structure.ema50_4h = 110;
    p.structure.ema20_1h = 101; p.structure.ema50_1h = 102;
    p.flow.taker3 = 0.4; p.context.btcChg1h = -0.5; p.context.ethChg1h = -0.4;
  });
  assert.equal(plan(shortPack, 8, -1).plan?.entry, 100.01);
});

test('ruleset drives session gate: 4-8h crypto has no sess gate', () => {
  const late = pack((p) => { p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z')); });
  const result = plan(late, 6);
  assert.equal(result.gates.some((gate) => gate.id === 'sess'), false);
  assert.equal(result.gates.find((gate) => gate.id === 'corr')?.pass, true);
});

test('funding within 10 minutes is blocked automatically from the fact pack', () => {
  const soon = pack((p) => { p.derivatives.funding!.nextFundingTime = p.ts + 5 * 60_000; });
  const result = plan(soon);
  assert.equal(result.valid, false);
  assert.ok(result.scenario.reasons.some((reason) => reason.includes('funding')));
});

test('invalid evaluations never return a plan', () => {
  const result = plan(pack((p) => { p.structure.swing6 = { low: 99.7, high: 101 }; }));
  assert.equal(result.valid, false);
  assert.equal(result.plan, null);
  assert.ok(result.hardFails.some((gate) => gate.id === 'cost'));
});

test('env guard blocks non-tradeable and stale filters, probes uncalibrated symbols', () => {
  const execEntries = [execEntry('BTCUSDT', 'BTC')];
  const dataEntries = [execEntry('BTCUSDT', 'BTC'), execEntry('BZUSDT', 'BZ', 'TRADIFI_PERPETUAL')];
  const baseEnv = { execEnv: 'demo' as const, dataEnv: 'prod' as const, execEntries, dataEntries, now: NOW };

  const missing = checkEnvGuard({ ...baseEnv, symbol: 'BZUSDT' });
  assert.equal(missing.code, 'SYMBOL_NOT_TRADEABLE');

  const stale = checkEnvGuard({ ...baseEnv, symbol: 'BTCUSDT', filtersAt: NOW - FILTER_TTL_MS - 1 });
  assert.equal(stale.code, 'FILTER_STALE');

  const uncalibrated = checkEnvGuard({ ...baseEnv, symbol: 'BTCUSDT', dataEntries: [] });
  assert.equal(uncalibrated.code, 'UNCALIBRATED');
  assert.equal(uncalibrated.probeOnly, true);

  const blocked = plan(pack((p) => { p.symbol = 'BZUSDT'; }), 8, 1, {
    env: { ...baseEnv, symbol: 'BZUSDT' }
  });
  assert.equal(blocked.valid, false);
  assert.equal(blocked.plan, null);
  assert.match(blocked.reasons[0] ?? '', /SYMBOL_NOT_TRADEABLE/);

  const probe = plan(pack(), 8, 1, {
    env: { ...baseEnv, symbol: 'BTCUSDT', dataEntries: [] }
  });
  assert.equal(probe.probe, true);
  assert.ok((probe.plan?.riskPct ?? 1) <= 0.25 + 1e-9);
});

test('plan carries rule version and hash for reproduction', () => {
  const result = plan(pack(), 12);
  assert.equal(result.plan?.ruleVersion, '2.0.0');
  assert.equal(result.plan?.ruleHash.length, 64);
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
  // 8h falls in 4-8h: no `sess` gate; full soft pass → q = 1.0.
  assert.ok(Math.abs(result.plan!.riskPct - 1.0) < 1e-9);
  assert.equal(result.tier, 'FULL');
});

test('BNB 2026-12-09 short is a soft-fail PROBE, not a hard block', () => {
  const bnb = pack((p) => {
    p.symbol = 'BNBUSDT';
    p.price = { last: 447.66, mark: 447.7, bid: 447.65, ask: 447.67, spreadPct: 0.004 };
    p.structure.ema20_4h = 453.04;
    p.structure.ema50_4h = 477.6;
    p.structure.ema20_1h = 448.74;
    p.structure.ema50_1h = 450;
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
  assert.equal(result.valid, true);
  assert.equal(result.tier, 'PROBE');
  assert.ok((result.plan?.riskPct ?? 1) <= 0.5 + 1e-9);
  // Crypto rulesets do not include the magnet gate; the BNB case fails correlation (soft).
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
  assert.equal(result.probe, true);
  // 2h cannot pass reach, so no ticket is issued at all.
  assert.equal(result.plan, null);
  const blocked = plan(pack(), 2, 1, { probeCountToday: 1 });
  assert.equal(blocked.valid, false);
  assert.ok(blocked.scenario.reasons.some((reason) => reason.includes('probe')));
});

test('B-01: every gate is classified hard/soft/horizon', () => {
  assert.equal(gateClass('data'), 'hard');
  assert.equal(gateClass('cost'), 'hard');
  assert.equal(gateClass('reach'), 'horizon');
  assert.equal(gateClass('trend4'), 'soft');
  assert.equal(gateClass('flow3'), 'soft');
  assert.equal(gateClass('corr'), 'soft');
  assert.equal(gateClass('sess'), 'soft');
  assert.equal(gateClass('vol'), 'soft');
  assert.equal(gateClass('mag0'), 'soft');
  assert.equal(gateClass('unknown_gate'), 'hard');
  const result = plan(pack());
  for (const gate of result.gates) assert.ok(GATE_CLASS[gate.id], gate.id);
});

test('B-01: a soft-only failure is PROBE with softFails details', () => {
  const result = plan(pack((p) => { p.flow.taker3 = 0.4; }));
  assert.equal(result.valid, true);
  assert.equal(result.tier, 'PROBE');
  assert.ok((result.plan?.riskPct ?? 1) <= 0.5 + 1e-9);
  assert.equal(result.softFails.length, 1);
  assert.equal(result.softFails[0]?.id, 'flow3');
  assert.equal(result.softFails[0]?.value, 0.4);
  assert.match(result.softFails[0]?.reason ?? '', /taker3/);
  // The ticket flag must match the tier the critic reads, and PROBE keeps the
  // H-03 0.5% cap rather than the 0.25% 2h probe cap.
  assert.equal(result.plan?.probe, true);
  assert.ok((result.plan?.riskPct ?? 0) > 0.25 + 1e-9);
});

test('B-01: a hard failure is NO_TRADE regardless of soft count', () => {
  const result = plan(pack((p) => { p.structure.swing6 = { low: 99.7, high: 101 }; }));
  assert.equal(result.valid, false);
  assert.equal(result.tier, 'NO_TRADE');
  assert.ok(result.hardFails.some((gate) => gate.id === 'cost'));
});

test('B-01: reach failure at 4h suggests 8h; 8h then passes', () => {
  const wide = pack((p) => { p.structure.swing6 = { low: 98.99, high: 101 }; });
  const four = plan(wide, 4);
  assert.equal(four.valid, false);
  assert.equal(four.tier, 'NO_TRADE');
  assert.ok(four.hardFails.some((gate) => gate.id === 'reach'));
  assert.deepEqual(four.horizonSuggestion, { hours: 8, bucket: '4-8h' });

  const eight = plan(wide, 8);
  assert.equal(eight.valid, true);
  assert.equal(eight.tier, 'FULL');
  assert.equal(eight.horizonSuggestion, null);
});

test('B-01: 2h and tradfi 1-4h stay NO_TRADE (empty cost/reach window)', () => {
  const two = plan(pack(), 2);
  assert.equal(two.valid, false);
  assert.equal(two.tier, 'NO_TRADE');

  const tradfi = pack((p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; });
  const four = plan(tradfi, 4);
  assert.equal(four.valid, false);
  assert.equal(four.tier, 'NO_TRADE');
});

test('H-06: low funding cost passes and is exposed on the plan', () => {
  const result = plan(pack((p) => { p.derivatives.funding!.fundingRate = 0.0001; }), 16);
  assert.equal(result.valid, true);
  assert.ok(result.plan);
  assert.ok(result.plan!.fundingCostR > 0.01 && result.plan!.fundingCostR < 0.02);
});

test('H-06: funding above 0.05R blocks the plan', () => {
  const result = plan(pack((p) => { p.derivatives.funding!.fundingRate = 0.001; }), 16);
  assert.equal(result.valid, false);
  assert.equal(result.tier, 'NO_TRADE');
  assert.ok(result.reasons.some((reason) => reason.includes('fundingCostR')));
});

test('H-06: a 4h hold ignores funding entirely', () => {
  const tight = pack((p) => {
    p.structure.swing6 = { low: 99.15, high: 101 };
    p.derivatives.funding!.fundingRate = 0.01;
  });
  const result = plan(tight, 4);
  assert.equal(result.valid, true);
  assert.equal(result.plan?.fundingCostR, 0);
});

test('H-06: 0.02–0.05R reduces size proportionally', () => {
  const base = plan(pack((p) => { p.derivatives.funding!.fundingRate = 0.0001; }), 16);
  const mid = plan(pack((p) => { p.derivatives.funding!.fundingRate = 0.00025; }), 16);
  assert.equal(mid.valid, true);
  assert.ok(mid.plan!.fundingCostR > 0.02 && mid.plan!.fundingCostR < 0.05);
  assert.ok(mid.plan!.riskPct < base.plan!.riskPct);
});

test('H-01: 12h uses the measured 12h row; 10h rounds up to 12h', () => {
  assert.equal(reachKeyForHours(8), '8h');
  assert.equal(reachKeyForHours(10), '12h');
  assert.equal(reachKeyForHours(12), '12h');
  assert.equal(reachKeyForHours(24), '24h');
  assert.equal(reachFor('crypto', '8-24h', 12).tp1Max, 2.08);
  assert.equal(reachFor('crypto', '8-24h', 24).tp1Max, 3.03);
  assert.equal(reachFor('crypto', '4-8h', 10).tp1Max, 2.08);
  assert.equal(reachFor('tradfi', '8-24h', 12).tp1Max, 1.74);
});

test('H-02: tier table by horizon and soft-fail count', () => {
  const full = plan(pack(), 12);
  assert.equal(full.tier, 'FULL');
  assert.equal(full.valid, true);

  const one = plan(pack((p) => { p.flow.taker3 = 0.4; }), 12);
  assert.equal(one.tier, 'PROBE');
  assert.ok((one.plan?.riskPct ?? 1) <= 0.5 + 1e-9);

  const two = plan(pack((p) => {
    p.flow.taker3 = 0.4;
    p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z'));
  }), 12);
  assert.equal(two.tier, 'MICRO');
  assert.ok((two.plan?.riskPct ?? 1) <= 0.25 + 1e-9);

  const twoBadTrend = plan(pack((p) => { p.structure.ema20_4h = 101; p.flow.taker3 = 0.4; }), 12);
  assert.equal(twoBadTrend.tier, 'NO_TRADE');
  assert.equal(twoBadTrend.valid, false);

  const one24 = plan(pack((p) => { p.flow.taker3 = 0.4; }), 24);
  assert.equal(one24.tier, 'NO_TRADE');
  assert.equal(one24.valid, false);

  const two24 = plan(pack((p) => {
    p.flow.taker3 = 0.4;
    p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z'));
  }), 24);
  assert.equal(two24.tier, 'NO_TRADE');
});

test('H-03: FULL keeps the formula; PROBE/MICRO are capped', () => {
  const wide = pack((p) => { p.structure.swing6 = { low: 98.89, high: 101 }; });
  const full = plan(wide, 8);
  assert.equal(full.tier, 'FULL');
  assert.ok(Math.abs(full.plan!.riskPct - 1.0) < 1e-9);

  const probe = plan(pack((p) => { p.flow.taker3 = 0.4; }), 12);
  assert.ok((probe.plan?.riskPct ?? 1) <= 0.5 + 1e-9);

  const micro = plan(pack((p) => {
    p.flow.taker3 = 0.4;
    p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z'));
  }), 12);
  assert.ok((micro.plan?.riskPct ?? 1) <= 0.25 + 1e-9);
  assert.ok(micro.plan!.notional <= EQUITY * 2);
  assert.ok(micro.plan!.margin <= EQUITY * 0.5);
});

test('B-02: q uses actual soft gates and is 1.0 on full pass', () => {
  const full = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 3, softPass: 3, softTotal: 3, tier: 'FULL', equity: EQUITY });
  assert.ok(Math.abs(full.riskPct - 1.0) < 1e-9);
  const partial = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 1, softPass: 1, softTotal: 3, tier: 'FULL', equity: EQUITY });
  assert.ok(Math.abs(partial.riskPct - 2 / 3) < 1e-6);
  const probe = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 1, softPass: 1, softTotal: 3, tier: 'PROBE', equity: EQUITY });
  assert.ok(Math.abs(probe.riskPct - 0.5) < 1e-9);
});

test('30 golden cases', () => {
  const cases: Array<{ name: string; patch?: (p: FactPack) => void; side?: 1 | -1; hours?: number; valid: boolean; fail?: string; scenario?: boolean }> = [
    { name: 'base long', valid: true },
    { name: 'trend mixed', patch: (p) => { p.structure.ema20_4h = 101; }, valid: true, fail: 'trend4' },
    { name: 'flow low', patch: (p) => { p.flow.taker3 = 0.4; }, valid: true, fail: 'flow3' },
    { name: 'cost tight stop', patch: (p) => { p.structure.swing6 = { low: 99.7, high: 101 }; }, valid: false, fail: 'cost' },
    { name: 'reach 2h', hours: 2, valid: false, fail: 'reach' },
    { name: 'rr tight 4-8h', patch: (p) => { p.structure.swing6 = { low: 99.9, high: 101 }; }, valid: false, fail: 'rr' },
    { name: 'corr down', patch: (p) => { p.context.btcChg1h = -1; }, valid: true, fail: 'corr' },
    { name: 'session late', hours: 12, patch: (p) => { p.context.session = sessionAt(Date.parse('2026-12-09T20:00:00Z')); }, valid: true, fail: 'sess' },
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
    { name: 'tradfi mag0', patch: (p) => { p.class = 'tradfi'; }, valid: true, fail: 'mag0' },
    { name: 'tradfi mag03', patch: (p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; p.structure.swing6 = { low: 99.5, high: 101 }; }, hours: 4, valid: false, fail: 'mag03' },
    { name: 'tradfi low vol', patch: (p) => { p.class = 'tradfi'; p.structure.ema20_4h = 99.5; p.structure.ema50_4h = 98; p.structure.atr4h = 1; p.structure.atr1hPct = 0.2; }, valid: false, fail: 'vol' },
    { name: 'short base', side: -1, patch: (p) => { p.structure.ema20_4h = 105; p.structure.ema50_4h = 110; p.structure.ema20_1h = 101; p.structure.ema50_1h = 102; p.structure.swing6 = { low: 99, high: 101 }; p.flow.taker3 = 0.4; p.context.btcChg1h = -0.5; p.context.ethChg1h = -0.4; }, valid: true },
    { name: 'short corr', side: -1, patch: (p) => { p.structure.ema20_4h = 105; p.structure.ema50_4h = 110; p.structure.ema20_1h = 101; p.structure.ema50_1h = 102; p.structure.swing6 = { low: 99, high: 101 }; p.flow.taker3 = 0.4; p.context.btcChg1h = 1; }, valid: true, fail: 'corr' },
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
    if (item.name === 'probe 2h') assert.equal(result.probe, true);
  }
});
