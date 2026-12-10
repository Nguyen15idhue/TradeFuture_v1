import type { FactPack } from '../factpack.js';
import type { AnalystMemo } from './schema.js';

export interface ObservationCheck {
  ok: boolean;
  issues: string[];
}

const INSTRUMENT = ['price.', 'structure.', 'flow.', 'derivatives.', 'liquidity.', 'contract.', 'context.asOf.', 'context.recentJournal'];
const MARKET = ['context.market.', 'context.btcChg', 'context.ethChg', 'context.beta'];
const EXTERNAL = ['context.news', 'context.newsStatus', 'context.newsRisk', 'context.session'];

/** B-04: the memo must cover all three blocks, not just the instrument. */
export function checkObservations(memo: AnalystMemo, pack: FactPack): ObservationCheck {
  const issues: string[] = [];
  const has = (prefixes: string[]): boolean =>
    memo.citations.some((citation) => prefixes.some((prefix) => citation.startsWith(prefix)));
  if (!has(INSTRUMENT)) issues.push('thiếu observation INSTRUMENT');
  if (!has(MARKET)) issues.push('thiếu observation MARKET');
  if (!has(EXTERNAL)) issues.push('thiếu observation EXTERNAL');

  const text = [memo.thesis, memo.whyNow, memo.whyNotWait, ...memo.risks, memo.invalidation].join(' ');
  if (pack.context.newsStatus !== 'ok' && /(không có tin|khong co tin|no news)/i.test(text)) {
    issues.push('newsStatus unknown nhưng memo nói "không có tin"');
  }
  return { ok: issues.length === 0, issues };
}
