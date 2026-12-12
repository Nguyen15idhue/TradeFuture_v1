import type { StoredPlan } from '../commands/planStore.js';

export interface ExposureCheck {
  ok: boolean;
  /** Live positions already open on this side. */
  openSameSide: number;
  limit: number;
}

/**
 * Cap live positions on one side. Crypto longs/shorts move together with BTC,
 * so three shorts opened within minutes are one leveraged beta bet, not three
 * independent trades. Paper entries are not counted: they carry no exposure.
 * `limit <= 0` disables the guard.
 */
export function sameSideExposure(plans: Iterable<StoredPlan>, side: 1 | -1, limit: number): ExposureCheck {
  let openSameSide = 0;
  for (const stored of plans) {
    if (stored.status === 'ENTERED_LIVE' && stored.plan.side === side) openSameSide += 1;
  }
  return { ok: limit <= 0 || openSameSide < limit, openSameSide, limit };
}

/** Human label used in the refusal message. */
export function sideLabel(side: 1 | -1): string {
  return side === 1 ? 'LONG' : 'SHORT';
}
