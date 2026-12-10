import { RULES } from './config.js';

export interface RiskInput {
  stopPct: number;
  atr1hPct: number;
  corePass: number;
  equity: number;
  drawdownPct?: number;
  consecutiveLosses?: number;
  portfolioRiskPct?: number;
  openPositions?: number;
  /** B-02: soft gates actually present in this rule set. */
  softPass?: number;
  softTotal?: number;
  /** H-03: tier cap applied after q; PROBE 0.5%, MICRO 0.25%. */
  tier?: 'FULL' | 'PROBE' | 'MICRO' | 'NO_TRADE';
}

export interface RiskResult {
  riskPct: number;
  riskUsdt: number;
  components: { base: number; q: number; v: number; d: number };
  blocked: boolean;
  reasons: string[];
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function computeRisk(input: RiskInput): RiskResult {
  const reasons: string[] = [];
  const base = Math.min(RULES.risk.maxPct, 2 * input.stopPct);
  const softTotal = Math.max(1, input.softTotal ?? 8);
  const softPass = input.softPass ?? input.corePass;
  // B-02: PROBE/MICRO get an absolute cap later; q must not shrink them twice.
  const q = input.tier && input.tier !== 'FULL' ? 1 : 0.5 + 0.5 * (softPass / softTotal);
  const v = clamp(1.2 / Math.max(0.1, input.atr1hPct), 0.5, 1.0);

  let d = 1;
  const drawdown = input.drawdownPct ?? 0;
  if (drawdown >= RULES.risk.drawdownStopPct) {
    d = 0;
    reasons.push(`drawdown ${drawdown.toFixed(1)}% ≥ ${RULES.risk.drawdownStopPct}%`);
  } else if (drawdown >= RULES.risk.drawdownHalfPct) {
    d = 0.5;
    reasons.push(`drawdown ${drawdown.toFixed(1)}% → risk ×0.5`);
  }
  if ((input.consecutiveLosses ?? 0) >= 2) {
    d *= RULES.risk.consecutiveLossMultiplier;
    reasons.push('2 lỗ liên tiếp → risk ×0.5');
  }

  const positions = input.openPositions ?? 0;
  if (positions >= RULES.risk.maxPositions) {
    reasons.push(`đã có ${positions} lệnh song song`);
    return { riskPct: 0, riskUsdt: 0, components: { base, q, v, d }, blocked: true, reasons };
  }

  let riskPct = clamp(base * q * v * d, RULES.risk.minPct, RULES.risk.maxPct);
  if (d === 0) riskPct = 0;
  // H-03: tier cap is applied after q and before portfolio/position caps.
  const tierCap = input.tier === 'PROBE' ? 0.5 : input.tier === 'MICRO' ? 0.25 : RULES.risk.maxPct;
  riskPct = Math.min(riskPct, tierCap);

  const used = input.portfolioRiskPct ?? 0;
  const remaining = RULES.risk.maxPortfolioPct - used;
  if (remaining <= 0) {
    reasons.push(`tổng risk đã dùng ${used.toFixed(2)}% ≥ ${RULES.risk.maxPortfolioPct}%`);
    return { riskPct: 0, riskUsdt: 0, components: { base, q, v, d }, blocked: true, reasons };
  }
  riskPct = Math.min(riskPct, remaining);

  const blocked = riskPct < RULES.risk.minPct;
  if (blocked && riskPct > 0) reasons.push(`risk ${riskPct.toFixed(2)}% dưới sàn ${RULES.risk.minPct}%`);

  return {
    riskPct: blocked ? 0 : riskPct,
    riskUsdt: blocked ? 0 : (input.equity * riskPct) / 100,
    components: { base, q, v, d },
    blocked,
    reasons
  };
}
