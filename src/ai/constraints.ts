/**
 * P-06: AI must not talk a trader out of a protected position without evidence.
 *
 * An open position with a live SL is not the same decision as "would I enter now".
 * Exit advice is only valid when it cites a *closed* bar and the structure is broken;
 * "momentum cạn", "cảm giác" and the re-entry heuristic are rejected.
 */

export const BANNED_EXIT_PHRASES = [
  'momentum cạn',
  'momentum can',
  'cảm giác',
  'cam giac',
  'chốt vì sợ',
  'chot vi so',
  'đóng ngay',
  'dong ngay',
  'close now',
  'exit now'
] as const;

/** "Nếu chưa vào có mở lại không" is a new-entry question, not an exit reason. */
export const REENTRY_HEURISTIC =
  /(nếu chưa vào|neu chua vao|có mở lại|co mo lai|would i (?:re)?enter|would you (?:re)?enter|mở lại lệnh|mo lai lenh)/i;

export interface ClosedBarRef {
  tf: '15m' | '1h';
  closeTime: number;
  close: number;
}

export interface ExitContext {
  /** SL/TP are still resting on the exchange. */
  hasProtection: boolean;
  /** A closed bar already broke the structure the plan was built on. */
  structureBroken: boolean;
  closedBar?: ClosedBarRef | null;
}

export interface ExitAdvice {
  action: 'HOLD' | 'HALF' | 'EXIT';
  reason: string;
  citations?: string[];
  context: ExitContext;
}

export interface ExitAdviceResult {
  ok: boolean;
  action: 'HOLD' | 'HALF' | 'EXIT' | 'REJECT';
  reasons: string[];
}

/** Only a closed-bar citation can justify leaving a position early. */
const CLOSED_BAR_CITATION = /^closed(15m|1h)\.(ts|closeTime|close)$/;

export function findForbiddenExitAdvice(texts: string[]): string[] {
  const issues: string[] = [];
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const phrase of BANNED_EXIT_PHRASES) {
      if (lower.includes(phrase)) issues.push(`lý do bị cấm: "${phrase}"`);
    }
    if (REENTRY_HEURISTIC.test(text)) issues.push('heuristic "nếu chưa vào có mở lại không" không tương đương lệnh mới');
  }
  return [...new Set(issues)];
}

export function evaluateExitAdvice(input: ExitAdvice): ExitAdviceResult {
  // HOLD never needs to justify itself: keeping protection is always allowed.
  // Check this before the phrase scan so "không đóng ngay"/"don't close now" cannot
  // turn a HOLD into a REJECT — those phrases only matter when they recommend an exit.
  if (input.action === 'HOLD') return { ok: true, action: 'HOLD', reasons: ['HOLD luôn hợp lệ'] };

  const forbidden = findForbiddenExitAdvice([input.reason]);
  if (forbidden.length > 0) return { ok: false, action: 'REJECT', reasons: forbidden };

  if (REENTRY_HEURISTIC.test(input.reason) && input.context.hasProtection && !input.context.structureBroken) {
    return {
      ok: false,
      action: 'REJECT',
      reasons: ['vị thế còn SL và cấu trúc chưa gãy: không dùng "nếu chưa vào có mở lại không" để thoát']
    };
  }

  const citesClosedBar = (input.citations ?? []).some((citation) => CLOSED_BAR_CITATION.test(citation));
  if (!citesClosedBar) {
    return { ok: false, action: 'REJECT', reasons: ['thiếu citation nến đã đóng (closed15m.ts / closed15m.close)'] };
  }
  if (!input.context.closedBar) {
    return { ok: false, action: 'REJECT', reasons: ['không có nến đóng để xác nhận'] };
  }
  if (input.action === 'EXIT' && !input.context.structureBroken) {
    return { ok: false, action: 'REJECT', reasons: ['EXIT cần nến đóng phá cấu trúc'] };
  }

  return { ok: true, action: input.action, reasons: ['có nến đóng xác nhận'] };
}
