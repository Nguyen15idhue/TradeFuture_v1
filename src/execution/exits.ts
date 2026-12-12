import type { TradePlan } from '../rules/plan.js';

export interface ExitBar {
  close: number;
}

export interface TrailMarket {
  donchian20Low: number;
  donchian20High: number;
  atr1h: number;
}

/** D-02: TP1 must be confirmed by a closed 15m bar, not a mark touch. */
export function isBarAboveTp1(plan: TradePlan, bar: ExitBar): boolean {
  return plan.side === 1 ? bar.close >= plan.tp1 : bar.close <= plan.tp1;
}

/** D-02: move SL to entry, plus 0.2R only when the spread is tight. */
export function beSl(plan: TradePlan): number {
  const stopDist = Math.abs(plan.entry - plan.sl);
  const buffer = (plan.spreadPct ?? 1) <= 0.05 ? 0.2 * stopDist : 0;
  return plan.side === 1 ? plan.entry + buffer : plan.entry - buffer;
}

/** D-02: trail only in the profitable direction; never lower a long's SL. */
export function trailSl(plan: TradePlan, currentSl: number, market: TrailMarket): number {
  if (!(market.atr1h > 0)) return currentSl;
  if (plan.side === 1) {
    return Math.max(currentSl, market.donchian20Low - 0.2 * market.atr1h);
  }
  return Math.min(currentSl, market.donchian20High + 0.2 * market.atr1h);
}

/** True when the new SL is a real improvement, not noise. */
export function isBetterSl(plan: TradePlan, currentSl: number, nextSl: number, atr1h: number): boolean {
  if (!(atr1h > 0)) return false;
  const epsilon = 0.05 * atr1h;
  return plan.side === 1 ? nextSl > currentSl + epsilon : nextSl < currentSl - epsilon;
}

/** P-04: checkpoint = ~25% horizon, minimum 3h for TREND; never past the time stop. */
export function checkpointHours(plan: TradePlan): number {
  const base = plan.playbook === 'BOUNCE_RECLAIM'
    ? Math.max(1, plan.horizonHours * 0.25)
    : Math.max(3, plan.horizonHours * 0.25);
  return Math.min(plan.horizonHours, base);
}

/** P-04: only take half when R >= 0 and no closed-bar confirmation. */
export function shouldPartial(plan: TradePlan, r: number, confirmed: boolean): boolean {
  return plan.playbook === 'BOUNCE_RECLAIM' && r >= 0 && !confirmed;
}
