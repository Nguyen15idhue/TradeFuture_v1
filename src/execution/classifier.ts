import type { Bar } from '../collectors/klines.js';
import type { SweepEvent } from './detector.js';

export type EventClassification = 'SWEEP_RECLAIM' | 'REVERSAL_CONFIRMED' | 'MIXED' | 'NOISE' | 'DATA_UNKNOWN';

export interface ClassifyInput {
  event: SweepEvent;
  bars15: Bar[];
  bars1h: Bar[];
  swingLow: number;
  swingHigh: number;
  flow3: number | null;
  btcChg1h: number;
  beta: number | null;
  newsId: string | null;
  newsKnown: boolean;
  btcKnown: boolean;
}

export interface ClassifiedEvent extends SweepEvent {
  classification: EventClassification;
  confirmations: number;
  reasons: string[];
}

/** C-03: rule-only classifier, shadow mode. No order action here. */
export function classifyEvent(input: ClassifyInput): ClassifiedEvent {
  const { event } = input;
  if (!input.newsKnown || !input.btcKnown || input.bars1h.length === 0 || input.bars15.length < 2) {
    return { ...event, classification: 'DATA_UNKNOWN', confirmations: 0, reasons: ['thiếu BTC/news/nến'] };
  }

  const last1h = input.bars1h.at(-1)!;
  const last15 = input.bars15.at(-1)!;
  const prev15 = input.bars15.at(-2)!;
  const long = event.side === 1;
  const reasons: string[] = [];

  const structureBreak = long ? last1h.c < input.swingLow : last1h.c > input.swingHigh;
  if (structureBreak) reasons.push('1h close phá cấu trúc');

  const flowBreak = input.flow3 !== null && (long ? input.flow3 < 0.45 : input.flow3 > 0.55);
  if (flowBreak) reasons.push('flow3 đảo');

  const btcAdverse = input.beta !== null && input.beta > 0.8
    && (long ? input.btcChg1h < -0.3 : input.btcChg1h > 0.3);
  if (btcAdverse) reasons.push('BTC 1h ngược hướng + beta');

  const newsAdverse = Boolean(input.newsId);
  if (newsAdverse) reasons.push('news adverse có timestamp');

  const confirmations = [structureBreak, flowBreak, btcAdverse, newsAdverse].filter(Boolean).length;
  const debounced = structureBreak
    || (long ? last15.c < input.swingLow && prev15.c < input.swingLow : last15.c > input.swingHigh && prev15.c > input.swingHigh);

  let classification: EventClassification;
  if (confirmations >= 3 && debounced) classification = 'REVERSAL_CONFIRMED';
  else if (confirmations === 2) classification = 'MIXED';
  else if (event.reclaim && confirmations <= 1) classification = 'SWEEP_RECLAIM';
  else classification = 'NOISE';

  return { ...event, classification, confirmations, reasons };
}
