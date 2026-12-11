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

export interface NumberToken {
  value: number;
  index: number;
  length: number;
}

export function extractNumberTokens(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  const pattern = /-?\d+(?:[.,]\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const previous = text[match.index - 1] ?? '';
    const next = text[match.index + match[0].length] ?? '';
    // Skip tokens like EMA20, ATR14, TP1, 4h, 1R; keep 54.2%.
    if (/[A-Za-z_]/.test(previous)) continue;
    if (/[A-Za-z]/.test(next)) continue;
    tokens.push({ value: Number(match[0].replace(',', '.')), index: match.index, length: match[0].length });
  }
  return tokens;
}

export function extractNumbers(text: string): number[] {
  return extractNumberTokens(text).map((token) => token.value);
}

/** B-05: context numbers are not market data; allow only when a known unit is adjacent. */
function isContextNumber(window: string, value: number, pack: FactPack): boolean {
  if ([1, 3, 15, 30, 50, 200].includes(value) && /\b(?:1|3|15|30|50|200)\s*(?:nến|nen|bar)\b/i.test(window)) return true;
  if ([2, 3].includes(value) && /\b(?:2|3)\s*R\b/i.test(window)) return true;
  if (value === 50 && /\b50\s*%/.test(window)) return true;
  if (value === 24 && /\b24\s*(?:h|giờ|gio)\b/i.test(window)) return true;
  if (value === 15 && /\b15\s*(?:phút|phut)\b/i.test(window)) return true;
  if (value === 0.5 && pack.structure.atr1h !== null && /\b0[.,]5\s*ATR\b/i.test(window)) return true;
  return false;
}

/**
 * Accept both the fact-pack path (`context.asOf.price`) and the shorter path the
 * analyst sees in the observation block (`asOf.price`, `market.btcChg1h`).
 * Resolution still requires the value to exist; only the prefix is optional.
 */
function resolveCitation(pack: FactPack, citation: string, plan: TradePlan | null): unknown {
  // The analyst sometimes drops the horizon suffix (`context.btcChg` instead of
  // `context.btcChg1h`). Accept the obvious aliases; never accept an invented path.
  const aliases: Record<string, string> = {
    'context.btcChg': 'context.btcChg1h',
    'context.ethChg': 'context.ethChg1h',
    'context.btcChange1h': 'context.btcChg1h',
    'context.ethChange1h': 'context.ethChg1h',
    'context.market.btcChg': 'context.market.btcChg1h',
    'context.market.ethChg': 'context.market.ethChg1h',
    'btcChg': 'context.btcChg1h',
    'ethChg': 'context.ethChg1h'
  };
  const path = aliases[citation] ?? citation;
  const roots: Array<Record<string, unknown>> = [
    pack as unknown as Record<string, unknown>,
    pack.context as unknown as Record<string, unknown>
  ];
  if (plan) roots.push({ plan: plan as unknown as Record<string, unknown> });
  for (const root of roots) {
    let current: unknown = root;
    for (const part of path.split('.')) {
      if (current === null || current === undefined || typeof current !== 'object') { current = undefined; break; }
      current = (current as Record<string, unknown>)[part];
    }
    if (current !== null && current !== undefined) return current;
  }
  return undefined;
}

export function checkNumeric(memo: AnalystMemo, pack: FactPack, plan: TradePlan | null): NumericCheck {
  const allowed = new Set<number>();
  collectNumbers(pack, allowed);
  if (plan) collectNumbers(plan, allowed);

  const numericIssues: string[] = [];
  const texts = [memo.thesis, memo.whyNow, memo.whyNotWait, ...memo.risks, memo.invalidation];
  for (const text of texts) {
    for (const token of extractNumberTokens(text)) {
      const window = text.slice(Math.max(0, token.index - 8), token.index + token.length + 10);
      if (isContextNumber(window, token.value, pack)) continue;
      const value = token.value;
      const found = [...allowed].some((candidate) => Math.abs(value - candidate) <= Math.max(0.01, Math.abs(candidate) * 0.005));
      if (!found) numericIssues.push(`số ${value} không có trong fact pack/plan`);
    }
  }

  const citationIssues: string[] = [];
  for (const citation of memo.citations) {
    if (!resolveCitation(pack, citation, plan)) citationIssues.push(`citation không tồn tại: ${citation}`);
  }

  return {
    ok: numericIssues.length === 0 && citationIssues.length === 0,
    numericIssues: [...new Set(numericIssues)],
    citationIssues: [...new Set(citationIssues)]
  };
}
