import type { TradePlan } from '../rules/plan.js';
import { RULES, bucketFor, reachFor } from '../rules/config.js';

export function nextHorizon(hours: number): number | null {
  if (hours <= 2) return 4;
  if (hours <= 4) return 8;
  if (hours <= 8) return 24;
  if (hours <= 12) return 24;
  if (hours <= 24) return 48;
  return null;
}

export interface ExtensionCheck {
  ok: boolean;
  hours?: number;
  reason?: string;
}

/** D-03: extend at most one bucket; bounce never extends. */
export function canExtendPlan(plan: TradePlan): ExtensionCheck {
  if (plan.playbook === 'BOUNCE_RECLAIM') return { ok: false, reason: 'bounce không gia hạn' };
  const next = nextHorizon(plan.horizonHours);
  if (next === null) return { ok: false, reason: 'không còn bucket' };
  const bucket = bucketFor(next);
  const row = reachFor(plan.assetClass, bucket, next);
  const reachPass = plan.stopPct <= row.p75 * 1.5 && plan.stopPct <= row.tp1Max && plan.stopPct * 2 <= row.p90;
  const [min, max] = RULES.rr[bucket];
  const rrPass = plan.stopPct >= min && plan.stopPct <= max;
  if (!reachPass || !rrPass) return { ok: false, reason: `reach/rr ${next}h fail` };
  return { ok: true, hours: next };
}
