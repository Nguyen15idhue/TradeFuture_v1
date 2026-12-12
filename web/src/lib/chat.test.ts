import { describe, expect, it } from 'vitest';
import { summarizeTrace } from './chat';

describe('summarizeTrace', () => {
  it('shows the active step while streaming', () => {
    const text = summarizeTrace([
      { kind: 'thinking', text: 'Đang suy nghĩ…' },
      { kind: 'tool', text: 'rank_plans(hours=4)', status: 'start' }
    ], undefined, true);
    expect(text).toBe('rank_plans(hours=4)');
  });

  it('truncates a long active step', () => {
    const text = summarizeTrace([{ kind: 'reasoning', text: 'x'.repeat(200) }], undefined, true);
    expect(text.length).toBeLessThanOrEqual(97);
    expect(text.endsWith('…')).toBe(true);
  });

  it('collapses to step count and tool chain when done', () => {
    const text = summarizeTrace([
      { kind: 'thinking', text: 'Đang suy nghĩ…' },
      { kind: 'tool', text: 'rank_plans(hours=4)', status: 'done' },
      { kind: 'tool', text: 'factpack(symbol=WLDUSDT)', status: 'done' }
    ], ['rank_plans', 'factpack'], false);
    expect(text).toBe('Quá trình · 3 bước · rank_plans → factpack');
  });

  it('flags an error step', () => {
    const text = summarizeTrace([{ kind: 'error', text: 'AI_UNAVAILABLE' }], undefined, false);
    expect(text).toBe('Quá trình · 1 bước · có lỗi');
  });

  it('handles an empty trace', () => {
    expect(summarizeTrace(undefined, undefined, true)).toBe('Đang xử lý…');
    expect(summarizeTrace(undefined, undefined, false)).toBe('Quá trình · 0 bước');
  });
});
