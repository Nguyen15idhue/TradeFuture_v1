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

/**
 * D-02: ATR buffer behind the Donchian edge. 0.2 ATR sat inside normal noise:
 * LINK 2026-12-13 was stopped at 0.42R on a bounce while TP2 was still 2R away.
 */
export const TRAIL_BUFFER_ATR = 0.5;

/** D-02: trail only once the trade already paid for the BE risk (R >= 1). */
export const TRAIL_MIN_R = 1;

/** D-02: trail only in the profitable direction; never lower a long's SL. */
export function trailSl(
  plan: TradePlan,
  currentSl: number,
  market: TrailMarket,
  bufferAtr = TRAIL_BUFFER_ATR
): number {
  if (!(market.atr1h > 0)) return currentSl;
  if (plan.side === 1) {
    return Math.max(currentSl, market.donchian20Low - bufferAtr * market.atr1h);
  }
  return Math.min(currentSl, market.donchian20High + bufferAtr * market.atr1h);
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

export interface CheckpointBar {
  closeTime: number;
  close: number;
}

export interface CheckpointStructure {
  broken: boolean;
  level: number;
  buffer: number;
  atr: number;
}

/**
 * D2-only: the checkpoint cut is driven by the thesis, not by a small negative
 * R. The SL was built as swing ± 0.3 ATR, so the swing level is recoverable
 * from the original SL; a closed 15m bar beyond it (plus a buffer) invalidates
 * the structure. Returns null when the data is not trustworthy (BOUNCE, stale
 * bar, missing ATR, or a swing too close to entry); the caller must then defer
 * instead of cutting on R alone.
 */
export function checkpointStructureAt(
  plan: TradePlan,
  closed15m: CheckpointBar | null | undefined,
  now: number
): CheckpointStructure | null {
  if (plan.playbook !== 'TREND') return null;
  if (!closed15m) return null;
  if (now - closed15m.closeTime > 20 * 60_000) return null;
  const atr = plan.atrPct
    ? (plan.atrPct / 100) * plan.entry
    : Math.abs(plan.entry - plan.sl);
  if (!(atr > 0)) return null;
  const level = plan.side === 1 ? plan.sl + 0.3 * atr : plan.sl - 0.3 * atr;
  if (Math.abs(level - plan.entry) < 0.5 * Math.abs(plan.entry - plan.sl)) return null;
  const buffer = Math.max(plan.entry * 0.0005, 0.1 * atr);
  const broken = plan.side === 1
    ? closed15m.close < level - buffer
    : closed15m.close > level + buffer;
  return { broken, level, buffer, atr };
}

/** P-04: only take half when R >= 0 and no closed-bar confirmation. */
export function shouldPartial(plan: TradePlan, r: number, confirmed: boolean): boolean {
  return plan.playbook === 'BOUNCE_RECLAIM' && r >= 0 && !confirmed;
}
