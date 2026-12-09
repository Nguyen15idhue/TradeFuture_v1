export interface AnalystMemo {
  symbol: string;
  horizon: string;
  side: 'LONG' | 'SHORT';
  thesis: string;
  whyNow: string;
  whyNotWait: string;
  risks: [string, string, string];
  invalidation: string;
  confidence: number;
  citations: string[];
}

export interface CriticMemo {
  verdict: 'PASS' | 'VETO';
  counter: [string, string, string];
  gateConflicts: string[];
  numericIssues: string[];
  notes: string;
}

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const stringArray = (value: unknown, min: number): value is string[] =>
  Array.isArray(value) && value.length >= min && value.every(nonEmpty);

const stringTriple = (value: unknown): value is [string, string, string] =>
  Array.isArray(value) && value.length === 3 && value.every(nonEmpty);

export function parseJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

export function validateAnalyst(value: unknown): ValidationResult<AnalystMemo> {
  const errors: string[] = [];
  const data = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (!data) return { ok: false, errors: ['memo không phải object'] };

  if (!nonEmpty(data.symbol)) errors.push('symbol');
  if (!nonEmpty(data.horizon)) errors.push('horizon');
  if (data.side !== 'LONG' && data.side !== 'SHORT') errors.push('side');
  if (!nonEmpty(data.thesis)) errors.push('thesis');
  if (!nonEmpty(data.whyNow)) errors.push('whyNow');
  if (!nonEmpty(data.whyNotWait)) errors.push('whyNotWait');
  if (!stringTriple(data.risks)) errors.push('risks phải là 3 chuỗi');
  if (!nonEmpty(data.invalidation)) errors.push('invalidation');
  if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 100) {
    errors.push('confidence 0-100');
  }
  if (!stringArray(data.citations, 1)) errors.push('citations');

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      symbol: data.symbol as string,
      horizon: data.horizon as string,
      side: data.side as 'LONG' | 'SHORT',
      thesis: data.thesis as string,
      whyNow: data.whyNow as string,
      whyNotWait: data.whyNotWait as string,
      risks: data.risks as [string, string, string],
      invalidation: data.invalidation as string,
      confidence: data.confidence as number,
      citations: data.citations as string[]
    }
  };
}

export function validateCritic(value: unknown): ValidationResult<CriticMemo> {
  const errors: string[] = [];
  const data = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (!data) return { ok: false, errors: ['critic không phải object'] };

  // Missing/invalid verdict must fail safe to VETO at the router level.
  if (data.verdict !== 'PASS' && data.verdict !== 'VETO') errors.push('verdict PASS|VETO');
  if (!stringTriple(data.counter)) errors.push('counter phải là 3 chuỗi');
  if (!stringArray(data.gateConflicts, 0)) errors.push('gateConflicts');
  if (!stringArray(data.numericIssues, 0)) errors.push('numericIssues');
  if (!nonEmpty(data.notes)) errors.push('notes');

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      verdict: data.verdict as 'PASS' | 'VETO',
      counter: data.counter as [string, string, string],
      gateConflicts: data.gateConflicts as string[],
      numericIssues: data.numericIssues as string[],
      notes: data.notes as string
    }
  };
}

export function vetoMemo(reason: string): CriticMemo {
  return {
    verdict: 'VETO',
    counter: [reason, 'schema/parse fail-safe', 'không đủ tin cậy để vào lệnh'],
    gateConflicts: [],
    numericIssues: [],
    notes: reason
  };
}
