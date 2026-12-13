import type { FactPack } from '../factpack.js';
import { RULES, RULES_HASH, bucketFor, reachFor, rulesetFor, type HorizonBucket, type Side } from './config.js';
import {
  gateCorr, gateCost, gateData, gateFlow, gateMagnet, gateRR, gateReach, gateSession, gateTrend, gateVol, gateClass,
  reachTargets, type GateResult
} from './gates.js';
import { computeRisk, type RiskResult } from './risk.js';
import { checkEnvGuard, type EnvGuardInput, type EnvGuardResult } from './envguard.js';

export interface ScenarioResult {
  blocked: boolean;
  reasons: string[];
  sizeMultiplier: number;
}

export function checkScenarios(pack: FactPack, options: { fundingMinutes?: number; gap?: boolean } = {}): ScenarioResult {
  const reasons: string[] = [];
  let sizeMultiplier = 1;
  const { scenarios } = RULES;

  if (pack.class === 'tradfi' && !pack.context.session.tradfiOpen) {
    return { blocked: true, reasons: ['TradFi ngoài giờ'], sizeMultiplier: 0 };
  }
  if (pack.context.newsRisk) return { blocked: true, reasons: ['tin lớn ±15 phút'], sizeMultiplier: 0 };
  if (options.fundingMinutes !== undefined && options.fundingMinutes < scenarios.fundingBlockMinutes) {
    return { blocked: true, reasons: [`sát funding ${options.fundingMinutes} phút`], sizeMultiplier: 0 };
  }
  if (options.gap) return { blocked: true, reasons: ['gap dữ liệu'], sizeMultiplier: 0 };

  const atr = pack.structure.atr1hPct;
  if (atr === null) return { blocked: true, reasons: ['thiếu ATR1h'], sizeMultiplier: 0 };
  if (atr < scenarios.lowVolAtrPct) return { blocked: true, reasons: [`vol thấp ATR ${atr.toFixed(2)}%`], sizeMultiplier: 0 };
  if (atr > scenarios.highVolAtrPct) { sizeMultiplier *= 0.8; reasons.push('vol cao → size ×0.8'); }

  const spread = pack.liquidity?.spreadPct ?? 100;
  if (spread > scenarios.blockSpreadPct) return { blocked: true, reasons: [`spread ${spread.toFixed(3)}% quá rộng`], sizeMultiplier: 0 };
  if (spread > scenarios.maxSpreadPct) { sizeMultiplier *= 0.6; reasons.push('spread rộng → size ×0.6'); }

  if (!pack.liquidity || pack.liquidity.thin) {
    sizeMultiplier *= 0.5;
    reasons.push('depth mỏng → size ×0.5');
  }

  return { blocked: false, reasons, sizeMultiplier };
}

export interface PlanRequest {
  pack: FactPack;
  side: Side;
  horizonHours: number;
  equity: number;
  portfolioRiskPct?: number;
  openPositions?: number;
  drawdownPct?: number;
  consecutiveLosses?: number;
  fundingMinutes?: number;
  gap?: boolean;
  probeCountToday?: number;
  env?: EnvGuardInput;
  /** P-03: trend is the default; BOUNCE_RECLAIM has its own gate set. */
  playbook?: 'TREND' | 'BOUNCE_RECLAIM';
  /** Test/ops override: allow bounce even when the rule flag is off. */
  allowBounce?: boolean;
  /**
   * Relaxed trader mode: a candidate with >= relaxedMinGates passing gates gets
   * a concrete ticket even when hard gates/scenario fail. Risk is floored to
   * RULES.risk.minPct and every failed gate stays in the reason list.
   */
  relaxed?: boolean;
  relaxedMinGates?: number;
  /** Internal: false on the adjusted evaluation so it cannot loop. */
  allowHorizonAdjust?: boolean;
  /** Horizons paused by ops (e.g. 8-24h after PF 0.17); no ticket is built. */
  disabledBuckets?: string[];
}

export interface TradePlan {
  symbol: string;
  side: Side;
  bucket: HorizonBucket;
  ruleset: string[];
  ruleVersion: string;
  ruleHash: string;
  assetClass: 'crypto' | 'tradfi';
  atrPct?: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
  stopPct: number;
  feeR: number;
  riskPct: number;
  riskUsdt: number;
  notional: number;
  margin: number;
  timeStop: number;
  expiresAt: number;
  probe: boolean;
  tier: PlanTier;
  spreadPct: number;
  horizonHours: number;
  playbook: 'TREND' | 'BOUNCE_RECLAIM';
  tp1Ratio: number;
  /** H-06: funding cost over the hold, expressed in R. */
  fundingCostR: number;
  /** Relaxed mode ticket: entry/SL/TP are usable, but the failed gates are advisory. */
  forced?: boolean;
  /** The ticket was moved to a wider horizon because stop/TP did not fit the requested one. */
  horizonAdjustedFrom?: number;
}

export interface PlanResult {
  valid: boolean;
  plan: TradePlan | null;
  gates: GateResult[];
  corePass: number;
  scenario: ScenarioResult;
  risk: RiskResult;
  reasons: string[];
  probe: boolean;
  env: EnvGuardResult | null;
  /** B-01: provisional tier; H-02 refines it by horizon. */
  tier: PlanTier;
  softFails: GateFailure[];
  hardFails: GateFailure[];
  horizonSuggestion: { hours: number; bucket: HorizonBucket } | null;
  /** Relaxed mode returned a ticket despite failed gates. */
  forced: boolean;
}

export type PlanTier = 'FULL' | 'PROBE' | 'MICRO' | 'NO_TRADE';

export interface GateFailure {
  id: string;
  value?: number;
  reason?: string;
}

const emptyRisk = (): RiskResult => ({
  riskPct: 0, riskUsdt: 0, components: { base: 0, q: 0, v: 0, d: 0 }, blocked: true, reasons: []
});

const toFailure = (gate: GateResult): GateFailure => ({ id: gate.id, value: gate.value, reason: gate.reason });

const noTrade = (reasons: string[], extra: Partial<PlanResult> = {}): PlanResult => ({
  valid: false,
  plan: null,
  gates: [],
  corePass: 0,
  scenario: { blocked: true, reasons, sizeMultiplier: 0 },
  risk: emptyRisk(),
  reasons,
  probe: false,
  env: null,
  tier: 'NO_TRADE',
  softFails: [],
  hardFails: [],
  horizonSuggestion: null,
  forced: false,
  ...extra
});

/** B-01: reach can be fixed by moving to a wider horizon; code, not AI, proposes it. */
export function suggestHorizon(
  assetClass: 'crypto' | 'tradfi',
  stopPct: number,
  currentHours: number,
  disabledBuckets: string[] = []
): { hours: number; bucket: HorizonBucket } | null {
  for (const hours of [2, 4, 8, 12, 24, 48]) {
    if (hours <= currentHours) continue;
    const bucket = bucketFor(hours);
    if (disabledBuckets.includes(bucket)) continue;
    const row = reachFor(assetClass, bucket, hours);
    const targets = reachTargets(assetClass, bucket, stopPct, hours);
    const reachPass = stopPct <= row.p75 * 1.5 && stopPct <= row.tp1Max && stopPct * 2 <= row.p90;
    const [min, max] = RULES.rr[bucket];
    if (reachPass && targets.tp1R >= 0.5 && stopPct >= min && stopPct <= max) return { hours, bucket };
  }
  return null;
}

export interface TierInput {
  hours: number;
  softFails: GateFailure[];
  hardFails: GateFailure[];
  trend4Pass: boolean;
  corrPass: boolean;
  bounce?: boolean;
}

/** H-02: tier is a function of horizon and *which* gates failed, not a raw count. */
export function tierFor(input: TierInput): PlanTier {
  if (input.hardFails.length > 0) return 'NO_TRADE';
  const soft = input.softFails.length;
  if (soft === 0) return 'FULL';
  if (soft === 1) return input.hours <= 12 ? 'PROBE' : 'NO_TRADE';
  if (soft === 2) {
    const microWindow = input.hours > 4 && input.hours <= 12;
    const structureOk = input.trend4Pass || input.bounce === true;
    return microWindow && structureOk && input.corrPass ? 'MICRO' : 'NO_TRADE';
  }
  return 'NO_TRADE';
}

const roundPrice = (value: number, tick: number): number => (tick > 0 ? Number((Math.round(value / tick) * tick).toFixed(10)) : value);
const roundDown = (value: number, step: number): number => (step > 0 ? Number((Math.floor(value / step) * step).toFixed(10)) : value);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function evaluatePlan(request: PlanRequest): PlanResult {
  const { pack, side, equity } = request;
  if (!Number.isFinite(request.horizonHours) || request.horizonHours <= 0 || request.horizonHours > 48) {
    const reason = `horizon không hợp lệ: ${request.horizonHours}`;
    return noTrade([reason]);
  }
  if (request.playbook === 'BOUNCE_RECLAIM') {
    if (!RULES.playbooks.bounce.enabled && !request.allowBounce) return noTrade(['BOUNCE_RECLAIM đang tắt (chờ E-02)']);
    return evaluateBouncePlan(request);
  }
  const bucket = bucketFor(request.horizonHours);
  if (request.disabledBuckets?.includes(bucket)) {
    return noTrade([`HORIZON_DISABLED: ${bucket} đang tạm dừng (PF 0.17 trên 8 lệnh)`], {});
  }
  const ruleset = rulesetFor(pack.class, bucket);
  const reasons: string[] = [];
  const env = request.env
    ? checkEnvGuard({ ...request.env, symbol: pack.symbol, now: request.env.now ?? pack.ts })
    : null;
  if (env?.code === 'SYMBOL_NOT_TRADEABLE' || env?.code === 'FILTER_STALE') {
    const reason = `${env.code}: ${env.reasons.join('; ')}`;
    return noTrade([reason], { env });
  }

  const atr = pack.structure.atr1h;
  const swing = pack.structure.swing6 ?? pack.structure.swing20;
  if (!atr || !swing) {
    return noTrade(['thiếu ATR/swing'], { env });
  }

  const tick = pack.contract?.tickSize ?? 0;
  const step = pack.contract?.stepSize ?? 0;
  // Maker entry: buy at bid, sell at ask. Crossing the spread would make this a taker order.
  let entry = side === 1 ? pack.price.bid : pack.price.ask;
  if (!(entry > 0)) entry = pack.price.last;
  entry = roundPrice(entry, tick);

  let sl = side === 1 ? swing.low - 0.3 * atr : swing.high + 0.3 * atr;
  sl = roundPrice(sl, tick);
  if (side === 1 ? sl >= entry : sl <= entry) {
    const fallback = pack.structure.swing20;
    if (fallback) {
      sl = side === 1 ? fallback.low - 0.3 * atr : fallback.high + 0.3 * atr;
      sl = roundPrice(sl, tick);
    }
  }
  if (side === 1 ? sl >= entry : sl <= entry) {
    return noTrade(['SL sai phía'], { env });
  }

  const stopDist = Math.abs(entry - sl);
  const stopPct = (stopDist / entry) * 100;

  // H-06: funding is a real cost for holds that cross funding times. Use ceil to stay conservative.
  const fundingRate = pack.derivatives.funding?.fundingRate ?? 0;
  const fundingPeriods = request.horizonHours >= 8 ? Math.ceil(request.horizonHours / 8) : 0;
  const directionalRate = side === 1 ? fundingRate : -fundingRate;
  const fundingCostR = fundingPeriods * Math.max(0, directionalRate) / Math.max(1e-9, stopPct / 100);

  // Context gates come from the rule set: crypto 4-8h/24-48h intentionally have no `sess`.
  const contextGates: GateResult[] = [];
  if (ruleset.includes('sess')) contextGates.push(gateSession(pack));
  if (ruleset.includes('vol')) contextGates.push(gateVol(pack));
  const coreGates = [
    gateData(pack),
    gateTrend(pack, side),
    gateFlow(pack, side),
    gateCost(pack, stopPct),
    gateReach(pack, stopPct, bucket, request.horizonHours),
    gateRR(stopPct, bucket),
    gateCorr(pack, side),
    ...contextGates
  ];
  const extras: GateResult[] = [];
  if (ruleset.includes('mag0')) extras.push(gateMagnet(pack, side, sl, 0));
  if (ruleset.includes('mag03')) extras.push(gateMagnet(pack, side, sl, 0.3));

  const gates = [...coreGates, ...extras];
  const corePass = coreGates.filter((gate) => gate.pass).length;
  const softGates = gates.filter((gate) => gateClass(gate.id) === 'soft');
  const softPass = softGates.filter((gate) => gate.pass).length;
  const softTotal = softGates.length;
  const softFails = gates.filter((gate) => !gate.pass && gateClass(gate.id) === 'soft').map(toFailure);
  const hardFails = gates.filter((gate) => !gate.pass && gateClass(gate.id) !== 'soft').map(toFailure);
  const tier = tierFor({
    hours: request.horizonHours,
    softFails,
    hardFails,
    trend4Pass: gates.find((gate) => gate.id === 'trend4')?.pass ?? false,
    corrPass: gates.find((gate) => gate.id === 'corr')?.pass ?? false,
    bounce: false
  });
  const funding = pack.derivatives.funding;
  const fundingMinutes = request.fundingMinutes ?? (
    funding ? Math.max(0, (funding.nextFundingTime - pack.ts) / 60_000) : undefined
  );
  const scenario = checkScenarios(pack, { fundingMinutes, gap: request.gap });

  const risk = computeRisk({
    stopPct,
    atr1hPct: pack.structure.atr1hPct ?? 0.1,
    corePass,
    softPass,
    softTotal,
    tier,
    equity,
    drawdownPct: request.drawdownPct,
    consecutiveLosses: request.consecutiveLosses,
    portfolioRiskPct: request.portfolioRiskPct,
    openPositions: request.openPositions
  });

  // Direction A: relaxed mode may ignore soft gates, but reach/rr are the
  // horizon geometry and stay hard. If the structural stop/TP do not fit the
  // requested horizon, move to the earliest wider horizon that fits (one pass).
  const reachGate = gates.find((gate) => gate.id === 'reach');
  const rrGate = gates.find((gate) => gate.id === 'rr');
  const horizonFit = (reachGate?.pass ?? true) && (rrGate?.pass ?? true);
  if (request.relaxed && !horizonFit && request.allowHorizonAdjust !== false) {
    const suggestion = suggestHorizon(pack.class, stopPct, request.horizonHours);
    if (!suggestion) {
      const fitReasons = [
        `HORIZON_FIT: stop ${stopPct.toFixed(2)}% không fit reach/rr của bất kỳ horizon ≤48h`,
        ...gates.filter((gate) => !gate.pass).map((gate) => `${gate.id}: ${gate.reason ?? 'fail'}`)
      ];
      return {
        valid: false,
        plan: null,
        gates,
        corePass,
        scenario,
        risk,
        reasons: fitReasons,
        probe: false,
        env,
        tier: 'NO_TRADE',
        softFails,
        hardFails,
        horizonSuggestion: null,
        forced: false
      };
    }
    const adjusted = evaluatePlan({
      ...request,
      horizonHours: suggestion.hours,
      allowHorizonAdjust: false
    });
    if (!adjusted.valid || !adjusted.plan) {
      return {
        ...adjusted,
        horizonSuggestion: suggestion,
        reasons: [
          `HORIZON_FIT: ${request.horizonHours}h fail; ${suggestion.hours}h cũng chưa dựng được ticket`,
          ...adjusted.reasons
        ]
      };
    }
    adjusted.plan.horizonAdjustedFrom = request.horizonHours;
    adjusted.horizonSuggestion = suggestion;
    adjusted.reasons.unshift(
      `HORIZON_FIT: ${request.horizonHours}h → ${suggestion.hours}h (stop ${stopPct.toFixed(2)}% không fit reach/rr ${request.horizonHours}h)`
    );
    return adjusted;
  }

  // `probe` is the ticket flag and must match the tier (a PROBE plan is a probe).
  // The 2h probe cap stays separate: H-03 already caps PROBE at 0.5%, so applying
  // the 0.25% 2h cap to every PROBE would shrink size twice.
  const probe2h = bucket === '2h' || env?.probeOnly === true;
  let riskPct = risk.riskPct;
  if (probe2h) {
    if (bucket === '2h' && (request.probeCountToday ?? 0) >= RULES.probe2h.maxPerDay) {
      scenario.blocked = true;
      scenario.reasons.push(`2h probe đã dùng ${request.probeCountToday}/${RULES.probe2h.maxPerDay} hôm nay`);
    }
    riskPct = Math.min(riskPct, RULES.probe2h.riskPct);
    if (env?.probeOnly) reasons.push(...env.reasons);
  }
  riskPct = riskPct * scenario.sizeMultiplier;
  // H-06: >0.05R is a hard block; 0.02–0.05R reduces size proportionally.
  if (fundingCostR > 0.05) {
    scenario.blocked = true;
    scenario.reasons.push(`fundingCostR ${fundingCostR.toFixed(3)}R > 0,05R`);
  } else if (fundingCostR > 0.02) {
    const fundingSizeMultiplier = clamp(1 - 0.5 * (fundingCostR - 0.02) / 0.03, 0.5, 1);
    riskPct *= fundingSizeMultiplier;
    reasons.push(`fundingCostR ${fundingCostR.toFixed(3)}R → size ×${fundingSizeMultiplier.toFixed(2)}`);
  }
  if (riskPct < RULES.risk.minPct) {
    scenario.blocked = true;
    scenario.reasons.push(`risk sau điều chỉnh ${riskPct.toFixed(2)}% dưới sàn`);
  }

  const targets = reachTargets(pack.class, bucket, stopPct, request.horizonHours);
  const tp1 = roundPrice(entry + side * (entry * targets.tp1Pct) / 100, tick);
  const tp2 = roundPrice(entry + side * (entry * targets.tp2Pct) / 100, tick);
  let riskUsdt = (equity * riskPct) / 100;
  let qty = roundDown(riskUsdt / stopDist, step);
  if (!(qty > 0) && step === 0) qty = riskUsdt / stopDist;
  let notional = qty * entry;
  let margin = notional / RULES.risk.leverage;
  const minQty = pack.contract?.minQty ?? 0;
  const minNotional = pack.contract?.minNotional ?? 0;
  const notionalCap = (equity * RULES.risk.notionalCapPct) / 100;
  const marginCap = (equity * RULES.risk.marginCapPct) / 100;
  const relaxedMin = Math.max(1, Math.min(7, request.relaxedMinGates ?? 5));
  const relaxedEligible = Boolean(request.relaxed) && corePass >= relaxedMin && pack.contract !== null && horizonFit;

  // Relaxed trader mode: a >=5/7 candidate always gets a ticket. The risk floor
  // and minimum order size are code-owned; every failed gate stays visible.
  if (relaxedEligible) {
    if (riskPct < RULES.risk.minPct) {
      riskPct = RULES.risk.minPct;
      reasons.push(`FORCED_RISK_FLOOR: ${riskPct.toFixed(2)}%`);
    }
    // The strict "below floor" line is superseded by the forced floor; keep
    // the ticket's risk unambiguous for the AI/user.
    scenario.reasons = scenario.reasons.filter((reason) => !reason.startsWith('risk sau điều chỉnh'));
    riskUsdt = (equity * riskPct) / 100;
    qty = roundDown(riskUsdt / stopDist, step);
    if (!(qty > 0) && step === 0) qty = riskUsdt / stopDist;
    const neededQty = Math.max(minQty, minNotional > 0 ? minNotional / entry : 0);
    if (neededQty > qty) {
      qty = step > 0 ? Math.ceil(neededQty / step) * step : neededQty;
      qty = Number(qty.toFixed(10));
      riskUsdt = qty * stopDist;
      riskPct = (riskUsdt / equity) * 100;
      reasons.push(`FORCED_MIN_SIZE: qty ${qty} (minQty/minNotional)`);
    }
    notional = qty * entry;
    margin = notional / RULES.risk.leverage;
    reasons.push(`FORCED_MODE: ${corePass}/${coreGates.length} cổng đạt; gate fail chỉ là cảnh báo`);
  }

  for (const gate of gates) if (!gate.pass) reasons.push(`${gate.id}: ${gate.reason ?? 'fail'}`);
  reasons.push(...scenario.reasons, ...risk.reasons);
  if (qty < minQty) reasons.push(`qty ${qty} < minQty ${minQty}`);
  if (notional < minNotional) reasons.push(`notional ${notional.toFixed(0)} < minNotional ${minNotional}`);
  if (notional > notionalCap) reasons.push(`notional ${notional.toFixed(0)} > cap ${notionalCap.toFixed(0)}`);
  if (margin > marginCap) reasons.push(`margin ${margin.toFixed(0)} > cap ${marginCap.toFixed(0)}`);
  if (!pack.contract) reasons.push('thiếu contract metadata');

  const strictBlocked = hardFails.length > 0 || scenario.blocked || riskPct <= 0 || pack.contract === null
    || qty < minQty || notional < minNotional || notional > notionalCap || margin > marginCap;
  const forced = relaxedEligible && qty > 0 && qty >= minQty && notional >= minNotional;
  if (forced && (notional > notionalCap || margin > marginCap || riskPct > RULES.risk.maxPct)) {
    reasons.push(`FORCED_CAP_WARNING: risk ${riskPct.toFixed(2)}% / notional ${notional.toFixed(0)} vượt cap mềm`);
  }
  const hardBlocked = forced ? false : strictBlocked;
  const resultTier: PlanTier = forced
    ? (corePass >= 7 ? 'FULL' : corePass >= 6 ? 'PROBE' : 'MICRO')
    : (hardBlocked ? 'NO_TRADE' : tier);
  const valid = forced || resultTier !== 'NO_TRADE';
  const probe = probe2h || resultTier !== 'FULL';
  const reachFail = gates.find((gate) => gate.id === 'reach' && !gate.pass);
  const horizonSuggestion = reachFail
    ? suggestHorizon(pack.class, stopPct, request.horizonHours, request.disabledBuckets)
    : null;

  // A failed evaluation must never hand callers a usable ticket.
  if (!valid) return { valid, plan: null, gates, corePass, scenario, risk, reasons, probe, env, tier: resultTier, softFails, hardFails, horizonSuggestion, forced };

  const plan: TradePlan = {
    symbol: pack.symbol,
    assetClass: pack.class,
    side,
    bucket,
    ruleset,
    ruleVersion: RULES.version,
    ruleHash: RULES_HASH,
    atrPct: pack.structure.atr1hPct ?? undefined,
    entry,
    sl,
    tp1,
    tp2,
    qty,
    stopPct,
    feeR: gateCost(pack, stopPct).value ?? Infinity,
    riskPct,
    riskUsdt,
    notional,
    margin,
    timeStop: pack.ts + request.horizonHours * 3_600_000,
    expiresAt: pack.ts + 5 * 60_000,
    probe,
    tier: resultTier,
    spreadPct: pack.liquidity?.spreadPct ?? pack.price.spreadPct,
    horizonHours: request.horizonHours,
    playbook: request.playbook ?? 'TREND',
    // TP1 sits closer to the measured move, so it carries the larger share.
    tp1Ratio: 0.6,
    fundingCostR,
    forced
  };

  return { valid, plan, gates, corePass, scenario, risk, reasons, probe, env, tier: resultTier, softFails, hardFails, horizonSuggestion, forced };
}

/**
 * P-03: BOUNCE_RECLAIM is a separate playbook, not a relaxation of trend gates.
 * It requires exhaustion + BTC reclaim + clean funding; SL is 1.5 ATR below structure.
 */
function evaluateBouncePlan(request: PlanRequest): PlanResult {
  const { pack, side, equity } = request;
  const hours = request.horizonHours;
  const env = request.env
    ? checkEnvGuard({ ...request.env, symbol: pack.symbol, now: request.env.now ?? pack.ts })
    : null;
  if (env?.code === 'SYMBOL_NOT_TRADEABLE' || env?.code === 'FILTER_STALE') {
    return noTrade([`${env.code}: ${env.reasons.join('; ')}`], { env });
  }
  if (hours < 4 || hours > 12) return noTrade(['BOUNCE_RECLAIM chỉ áp dụng 4–12h'], { env });
  const bucket = bucketFor(hours);
  if (request.disabledBuckets?.includes(bucket)) {
    return noTrade([`HORIZON_DISABLED: ${bucket} đang tạm dừng`], { env });
  }
  const bounce = RULES.playbooks.bounce;
  const atr = pack.structure.atr1h;
  const swing = pack.structure.swing6 ?? pack.structure.swing20;
  if (!atr || !swing || !pack.contract) return noTrade(['thiếu ATR/swing/contract'], { env });

  const tick = pack.contract.tickSize ?? 0;
  const step = pack.contract.stepSize ?? 0;
  let entry = side === 1 ? pack.price.bid : pack.price.ask;
  if (!(entry > 0)) entry = pack.price.last;
  entry = roundPrice(entry, tick);
  let sl = side === 1 ? swing.low - bounce.slAtr * atr : swing.high + bounce.slAtr * atr;
  sl = roundPrice(sl, tick);
  if (side === 1 ? sl >= entry : sl <= entry) return noTrade(['SL bounce sai phía'], { env });

  const stopDist = Math.abs(entry - sl);
  const stopPct = (stopDist / entry) * 100;
  const funding = pack.derivatives.funding;
  const fundingRate = funding?.fundingRate ?? 0;
  // H-06 applies to every playbook, including bounce 8–12h: a crowded funding
  // leg must not be allowed just because the bounce gate set passed.
  const fundingPeriods = hours >= 8 ? Math.ceil(hours / 8) : 0;
  const directionalRate = side === 1 ? fundingRate : -fundingRate;
  const fundingCostR = fundingPeriods * Math.max(0, directionalRate) / Math.max(1e-9, stopPct / 100);
  const rsi = pack.structure.rsi15;
  const rsiPass = rsi !== null && (side === 1 ? rsi <= 30 : rsi >= 70);
  const lowsPass = pack.structure.higherLows >= 3;
  const btcPass = side === 1 ? pack.context.btcReclaim : pack.context.btcChg1h < -0.3;
  const crowded = side === 1 ? fundingRate > bounce.fundingCrowdedAbs : fundingRate < -bounce.fundingCrowdedAbs;
  const fundingPass = !crowded;
  const fee = (2 * RULES.fees[pack.class]) / (stopPct / 100);
  const costPass = fee <= bounce.costGate;

  const gates: GateResult[] = [
    gateData(pack),
    { id: 'bounceRsi', pass: rsiPass, reason: rsiPass ? undefined : `RSI15 ${rsi ?? 'n/a'} không đạt`, value: rsi ?? undefined },
    { id: 'bounceLows', pass: lowsPass, reason: lowsPass ? undefined : `higherLows ${pack.structure.higherLows} < 3`, value: pack.structure.higherLows },
    { id: 'bounceBtc', pass: btcPass, reason: btcPass ? undefined : 'BTC chưa reclaim / chưa thuận', value: pack.context.btcChg1h },
    { id: 'bounceFunding', pass: fundingPass, reason: fundingPass ? undefined : `funding ${(fundingRate * 100).toFixed(4)}% crowded`, value: fundingRate },
    { id: 'cost', pass: costPass, reason: costPass ? undefined : `feeR ${fee.toFixed(3)} > ${bounce.costGate}`, value: fee },
    gateReach(pack, stopPct, bucket, hours),
    gateRR(stopPct, bucket),
    gateCorr(pack, side)
  ];
  const corePass = gates.filter((gate) => gate.pass).length;
  const fundingMinutes = funding ? Math.max(0, (funding.nextFundingTime - pack.ts) / 60_000) : undefined;
  const scenario = checkScenarios(pack, { fundingMinutes, gap: request.gap });
  const risk = computeRisk({
    stopPct,
    atr1hPct: pack.structure.atr1hPct ?? 0.1,
    corePass,
    softPass: 0,
    softTotal: 0,
    tier: 'FULL',
    equity,
    drawdownPct: request.drawdownPct,
    consecutiveLosses: request.consecutiveLosses,
    portfolioRiskPct: request.portfolioRiskPct,
    openPositions: request.openPositions
  });
  let riskPct = Math.min(risk.riskPct, bounce.riskCapPct) * scenario.sizeMultiplier;
  // H-06: >0,05R is a hard block; 0,02–0,05R reduces size proportionally.
  if (fundingCostR > 0.05) {
    scenario.blocked = true;
    scenario.reasons.push(`fundingCostR ${fundingCostR.toFixed(3)}R > 0,05R`);
  } else if (fundingCostR > 0.02) {
    const fundingSizeMultiplier = clamp(1 - 0.5 * (fundingCostR - 0.02) / 0.03, 0.5, 1);
    riskPct *= fundingSizeMultiplier;
    scenario.reasons.push(`fundingCostR ${fundingCostR.toFixed(3)}R → size ×${fundingSizeMultiplier.toFixed(2)}`);
  }
  if (riskPct < RULES.risk.minPct) {
    scenario.blocked = true;
    scenario.reasons.push(`risk bounce ${riskPct.toFixed(2)}% dưới sàn`);
  }

  const bounceTargets = reachTargets(pack.class, bucket, stopPct, hours);
  const tp1 = roundPrice(entry + side * (entry * bounceTargets.tp1Pct) / 100, tick);
  const tp2 = roundPrice(entry + side * (entry * bounceTargets.tp2Pct) / 100, tick);
  const riskUsdt = (equity * riskPct) / 100;
  let qty = roundDown(riskUsdt / stopDist, step);
  if (!(qty > 0) && step === 0) qty = riskUsdt / stopDist;
  const notional = qty * entry;
  const margin = notional / RULES.risk.leverage;
  const minQty = pack.contract.minQty ?? 0;
  const minNotional = pack.contract.minNotional ?? 0;
  const notionalCap = (equity * RULES.risk.notionalCapPct) / 100;
  const marginCap = (equity * RULES.risk.marginCapPct) / 100;

  const reasons: string[] = [];
  for (const gate of gates) if (!gate.pass) reasons.push(`${gate.id}: ${gate.reason ?? 'fail'}`);
  reasons.push(...scenario.reasons, ...risk.reasons);
  if (qty < minQty) reasons.push(`qty ${qty} < minQty ${minQty}`);
  if (notional < minNotional) reasons.push(`notional ${notional.toFixed(0)} < minNotional ${minNotional}`);
  if (notional > notionalCap) reasons.push(`notional ${notional.toFixed(0)} > cap ${notionalCap.toFixed(0)}`);
  if (margin > marginCap) reasons.push(`margin ${margin.toFixed(0)} > cap ${marginCap.toFixed(0)}`);

  const hardFails = gates.filter((gate) => !gate.pass).map(toFailure);
  const valid = hardFails.length === 0 && !scenario.blocked && riskPct > 0
    && qty >= minQty && notional >= minNotional && notional <= notionalCap && margin <= marginCap;
  const tier: PlanTier = valid ? 'FULL' : 'NO_TRADE';
  const reachFail = gates.find((gate) => gate.id === 'reach' && !gate.pass);
  const horizonSuggestion = reachFail ? suggestHorizon(pack.class, stopPct, hours) : null;
  if (!valid) {
    return { valid: false, plan: null, gates, corePass, scenario, risk, reasons, probe: false, env, tier, softFails: [], hardFails, horizonSuggestion, forced: false };
  }

  const plan: TradePlan = {
    symbol: pack.symbol,
    assetClass: pack.class,
    side,
    bucket,
    ruleset: ['BOUNCE_RECLAIM'],
    ruleVersion: RULES.version,
    ruleHash: RULES_HASH,
    atrPct: pack.structure.atr1hPct ?? undefined,
    entry,
    sl,
    tp1,
    tp2,
    qty,
    stopPct,
    feeR: fee,
    riskPct,
    riskUsdt,
    notional,
    margin,
    timeStop: pack.ts + hours * 3_600_000,
    expiresAt: pack.ts + 5 * 60_000,
    probe: false,
    tier,
    spreadPct: pack.liquidity?.spreadPct ?? pack.price.spreadPct,
    horizonHours: hours,
    playbook: 'BOUNCE_RECLAIM',
    tp1Ratio: bounce.tp1Ratio,
    fundingCostR
  };
  return { valid, plan, gates, corePass, scenario, risk, reasons, probe: false, env, tier, softFails: [], hardFails, horizonSuggestion, forced: false };
}

export { clamp };
