export const SLIPPAGE_LIMIT_PCT = 0.3;

/** Positive means worse than the plan (paid more / sold lower). */
export function slippagePct(side: 1 | -1, planEntry: number, fillPrice: number): number {
  if (!(planEntry > 0) || !(fillPrice > 0)) return 0;
  return side === 1 ? (fillPrice / planEntry - 1) * 100 : (planEntry / fillPrice - 1) * 100;
}
