import type { FactPack } from '../factpack.js';
import type { TradePlan } from '../rules/plan.js';
import type { AnalystMemo } from './schema.js';

export interface NumericCheck {
  ok: boolean;
  numericIssues: string[];
  citationIssues: string[];
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

function collectNumbers(value: unknown, out: Set<number>, depth = 0): void {
  if (depth > 8) return;
  if (typeof value === 'number' && Number.isFinite(value)) {
    out.add(value);
    out.add(Math.abs(value));
    out.add(round(value * 100, 2));
    out.add(round(value / 100, 4));
    out.add(round(value, 2));
    out.add(round(value, 4));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, out, depth + 1);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectNumbers(item, out, depth + 1);
  }
}

export function extractNumbers(text: string): number[] {
  const numbers: number[] = [];
  const pattern = /-?\d+(?:[.,]\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const previous = text[match.index - 1] ?? '';
    const next = text[match.index + match[0].length] ?? '';
    // Skip tokens like EMA20, ATR14, TP1, 4h, 1R; keep 54.2%.
    if (/[A-Za-z_]/.test(previous)) continue;
    if (/[A-Za-z]/.test(next)) continue;
    numbers.push(Number(match[0].replace(',', '.')));
  }
  return numbers;
}

export function checkNumeric(memo: AnalystMemo, pack: FactPack, plan: TradePlan | null): NumericCheck {
  const allowed = new Set<number>();
  collectNumbers(pack, allowed);
  if (plan) collectNumbers(plan, allowed);

  const numericIssues: string[] = [];
  const texts = [memo.thesis, memo.whyNow, memo.whyNotWait, ...memo.risks, memo.invalidation];
  for (const text of texts) {
    for (const value of extractNumbers(text)) {
      const found = [...allowed].some((candidate) => Math.abs(value - candidate) <= Math.max(0.01, Math.abs(candidate) * 0.005));
      if (!found) numericIssues.push(`số ${value} không có trong fact pack/plan`);
    }
  }

  const citationIssues: string[] = [];
  for (const citation of memo.citations) {
    const parts = citation.split('.');
    let current: unknown = pack;
    for (const part of parts) {
      if (current === null || current === undefined || typeof current !== 'object') { current = undefined; break; }
      current = (current as Record<string, unknown>)[part];
    }
    if (current === null || current === undefined) citationIssues.push(`citation không tồn tại: ${citation}`);
  }

  return {
    ok: numericIssues.length === 0 && citationIssues.length === 0,
    numericIssues: [...new Set(numericIssues)],
    citationIssues: [...new Set(citationIssues)]
  };
}
