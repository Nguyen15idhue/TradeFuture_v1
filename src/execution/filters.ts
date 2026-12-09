import type { TradePlan } from '../rules/plan.js';

export interface ContractFilters {
  tickSize: number;
  stepSize: number;
  minQty: number;
  maxQty?: number;
  minNotional: number;
}

export interface ValidatedOrder {
  ok: boolean;
  code?: string;
  reasons: string[];
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
}

export const roundPrice = (value: number, tick: number): number =>
  tick > 0 ? Number((Math.round(value / tick) * tick).toFixed(10)) : value;

export const roundDown = (value: number, step: number): number =>
  step > 0 ? Number((Math.floor(value / step) * step).toFixed(10)) : value;

export function validatePlanOrder(plan: TradePlan, filters: ContractFilters): ValidatedOrder {
  const reasons: string[] = [];
  if (!(plan.entry > 0) || !(plan.sl > 0) || !(plan.tp1 > 0) || !(plan.qty > 0)) reasons.push('giá/qty <= 0');

  const entry = roundPrice(plan.entry, filters.tickSize);
  const sl = roundPrice(plan.sl, filters.tickSize);
  const tp1 = roundPrice(plan.tp1, filters.tickSize);
  const tp2 = roundPrice(plan.tp2, filters.tickSize);
  const qty = roundDown(plan.qty, filters.stepSize);

  if (qty < filters.minQty) reasons.push(`qty ${qty} < minQty ${filters.minQty}`);
  if (filters.maxQty !== undefined && filters.maxQty > 0 && qty > filters.maxQty) {
    reasons.push(`qty ${qty} > maxQty ${filters.maxQty}`);
  }
  if (qty * entry < filters.minNotional) reasons.push(`notional ${(qty * entry).toFixed(2)} < minNotional ${filters.minNotional}`);
  if (plan.side === 1 ? !(sl < entry && tp1 > entry && tp2 > tp1) : !(sl > entry && tp1 < entry && tp2 < tp1)) {
    reasons.push('entry/SL/TP sai thứ tự');
  }

  const ok = reasons.length === 0;
  return { ok, code: ok ? undefined : 'FILTER_INVALID', reasons, entry, sl, tp1, tp2, qty };
}

export function splitQty(total: number, step: number, firstRatio = 0.4): [number, number] {
  const first = roundDown(total * firstRatio, step);
  const second = roundDown(total - first, step);
  return [first, second];
}
