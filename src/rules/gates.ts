import type { FactPack } from '../factpack.js';
import { RULES, reachFor, type HorizonBucket, type Side } from './config.js';

export interface GateResult {
  id: string;
  pass: boolean;
  reason?: string;
  value?: number;
}

/** B-01: how a failed gate affects a plan. `horizon` gates are hard for the current horizon. */
export type GateClass = 'hard' | 'soft' | 'horizon';

export const GATE_CLASS: Record<string, GateClass> = {
  data: 'hard',
  cost: 'hard',
  rr: 'hard',
  reach: 'horizon',
  trend4: 'soft',
  flow3: 'soft',
  corr: 'soft',
  vol: 'soft',
  mag: 'soft',
  mag0: 'soft',
  mag03: 'soft',
  sess: 'soft'
};

export const gateClass = (id: string): GateClass => GATE_CLASS[id] ?? 'hard';

const ok = (id: string, value?: number): GateResult => ({ id, pass: true, value });
const fail = (id: string, reason: string, value?: number): GateResult => ({ id, pass: false, reason, value });

export function feeR(pack: FactPack, stopPct: number): number {
  const fee = RULES.fees[pack.class];
  return stopPct > 0 ? (2 * fee) / (stopPct / 100) : Infinity;
}

export function gateData(pack: FactPack): GateResult {
  return pack.valid ? ok('data') : fail('data', `fact pack thiếu: ${pack.missing.join(', ')}`);
}

export function gateTrend(pack: FactPack, side: Side): GateResult {
  const price = pack.price.last;
  const ema20 = pack.structure.ema20_4h;
  const ema50 = pack.structure.ema50_4h;
  const ema20_1h = pack.structure.ema20_1h;
  const ema50_1h = pack.structure.ema50_1h;
  if (ema20 === null || ema50 === null || ema20_1h === null || ema50_1h === null) {
    return fail('trend4', 'thiếu EMA 1h/4h');
  }
  const direction = (fast: number, slow: number): number =>
    price > fast && fast > slow ? 1 : price < fast && fast < slow ? -1 : 0;
  const trend4 = direction(ema20, ema50);
  const trend1 = direction(ema20_1h, ema50_1h);
  if (trend4 === side && trend1 === side) return ok('trend4', trend4);
  return fail('trend4', `trend 4h=${trend4}, 1h=${trend1} không cùng side=${side}`, trend4);
}

export function gateFlow(pack: FactPack, side: Side): GateResult {
  const ratio = pack.flow.taker3;
  if (ratio === null) return fail('flow3', 'thiếu taker3');
  const pass = side === 1 ? ratio >= RULES.flow.minBuy : ratio <= RULES.flow.maxBuy;
  return pass ? ok('flow3', ratio) : fail('flow3', `taker3 ${(ratio * 100).toFixed(1)}% không thuận`, ratio);
}

export function gateCost(pack: FactPack, stopPct: number): GateResult {
  const value = feeR(pack, stopPct);
  const limit = RULES.costGate[pack.class];
  return value <= limit ? ok('cost', value) : fail('cost', `feeR ${value.toFixed(3)} > ${limit}`, value);
}

export interface ReachTargets {
  /** TP1 distance in % of entry, capped by the measured 0.7*P75. */
  tp1Pct: number;
  /** TP2 distance in % of entry, capped by the measured P90. */
  tp2Pct: number;
  /** TP1 as a multiple of the stop (R). */
  tp1R: number;
  /** TP2 as a multiple of the stop (R). */
  tp2R: number;
}

/**
 * H-01: the targets must live inside the measured move. A fixed 1R/2R on a 2.5%
 * stop of a 4h horizon (P75 1.69%, P90 3.07%) cannot be reached — 16 trades, 37%
 * TP1 hits and PF 0.93 came from exactly that mismatch.
 */
export function reachTargets(
  assetClass: 'crypto' | 'tradfi',
  bucket: HorizonBucket,
  stopPct: number,
  hours?: number
): ReachTargets {
  const row = reachFor(assetClass, bucket, hours);
  const tp1Pct = Math.min(stopPct, row.tp1Max);
  const tp2Pct = Math.min(stopPct * 2, row.p90);
  return {
    tp1Pct,
    tp2Pct: Math.max(tp2Pct, tp1Pct),
    tp1R: stopPct > 0 ? tp1Pct / stopPct : 0,
    tp2R: stopPct > 0 ? Math.max(tp2Pct, tp1Pct) / stopPct : 0
  };
}

export function gateReach(pack: FactPack, stopPct: number, bucket: HorizonBucket, hours?: number): GateResult {
  const row = reachFor(pack.class, bucket, hours);
  const tp1Pct = stopPct;
  const tp2Pct = stopPct * 2;
  const pass = stopPct <= row.p75 * 1.5 && tp1Pct <= row.tp1Max && tp2Pct <= row.p90;
  return pass
    ? ok('reach', tp1Pct)
    : fail('reach', `TP1 ${tp1Pct.toFixed(2)}% > ${row.tp1Max}% hoặc TP2 ${tp2Pct.toFixed(2)}% > ${row.p90}%`, tp1Pct);
}

export function gateRR(stopPct: number, bucket: HorizonBucket): GateResult {
  const [min, max] = RULES.rr[bucket];
  return stopPct >= min && stopPct <= max ? ok('rr', stopPct) : fail('rr', `stop ${stopPct.toFixed(2)}% ngoài ${min}-${max}%`, stopPct);
}

export function gateCorr(pack: FactPack, side: Side): GateResult {
  const threshold = RULES.corr.thresholdPct;
  const btc = pack.context.btcChg1h;
  const eth = pack.context.ethChg1h;
  const pass = side === 1 ? btc > -threshold && eth > -threshold : btc < threshold && eth < threshold;
  return pass ? ok('corr') : fail('corr', `BTC ${btc.toFixed(2)}% / ETH ${eth.toFixed(2)}% ngược hướng`, btc);
}

export function gateSession(pack: FactPack): GateResult {
  if (pack.class === 'tradfi') {
    return pack.context.session.tradfiOpen ? ok('sess') : fail('sess', 'TradFi ngoài giờ');
  }
  const hour = pack.context.session.utcHour;
  const pass = hour >= RULES.sessions.cryptoStartHour && hour < RULES.sessions.cryptoEndHour;
  return pass ? ok('sess', hour) : fail('sess', `giờ ${hour.toFixed(1)} UTC ngoài phiên crypto`, hour);
}

export function gateVol(pack: FactPack): GateResult {
  const atr = pack.structure.atr1hPct;
  if (atr === null) return fail('vol', 'thiếu ATR1h');
  return atr >= RULES.vol.minPct && atr <= RULES.vol.maxPct ? ok('vol', atr) : fail('vol', `ATR1h ${atr.toFixed(2)}% ngoài ${RULES.vol.minPct}-${RULES.vol.maxPct}%`, atr);
}

export function gateMagnet(pack: FactPack, side: Side, sl: number, bufferAtr = 0): GateResult {
  const ema = pack.structure.ema20_4h;
  const atr4h = pack.structure.atr4h;
  if (ema === null || atr4h === null) return fail('mag', 'thiếu EMA20/ATR 4h');
  const buffer = bufferAtr * atr4h;
  const pass = side === 1 ? sl < ema - buffer : sl > ema + buffer;
  return pass ? ok(bufferAtr > 0 ? 'mag03' : 'mag0') : fail(bufferAtr > 0 ? 'mag03' : 'mag0', 'SL nằm trong nam châm EMA20 4h', ema);
}
