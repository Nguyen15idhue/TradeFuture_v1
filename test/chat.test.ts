import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatService, parseChatMode } from '../src/chat/chatService.js';
import { DraftStore } from '../src/chat/drafts.js';
import { classifyIntent } from '../src/chat/intent.js';
import { answerKnowledge } from '../src/chat/knowledge.js';
import type { AskService } from '../src/chat/askService.js';
import type { ExecuteService } from '../src/chat/executeService.js';

const setup = (opts: { close?: (symbol: string) => Promise<{ ok: boolean; reply: string; data: unknown; code?: string }> } = {}) => {
  let now = 1_000_000;
  const calls: string[] = [];
  const ask = {
    knowledge: () => { calls.push('knowledge'); return { ok: true, reply: '7 gate...', data: { citations: ['src/rules/gates.ts:23'] } }; },
    data: async () => { calls.push('data'); return { ok: true, reply: 'BNB data', data: { citations: ['price.last'] } }; },
    external: async () => { calls.push('external'); return { ok: true, reply: 'news', data: { citations: ['https://example.test'] } }; },
    scout: async () => { calls.push('scout'); return { ok: true, reply: 'scout', data: { items: [], citations: [] } }; },
    allSymbol: async () => { calls.push('allsymbol'); return { ok: true, reply: 'scan', data: {} }; },
    oneSymbol: async () => { calls.push('onesymbol'); return { ok: true, reply: 'one', data: {} }; },
    ask: async () => { calls.push('ask'); return { ok: true, reply: 'ask', data: {} }; },
    status: async () => { calls.push('status'); return { ok: true, reply: 'positions 0', data: {} }; },
    risk: async () => { calls.push('risk'); return { ok: true, reply: 'risk 0', data: {} }; },
    help: () => { calls.push('help'); return { ok: true, reply: 'help', data: {} }; }
  } as unknown as AskService;
  const execute = {
    plan: async () => { calls.push('plan'); return { ok: true, reply: 'plan', data: {} }; },
    enter: async () => { calls.push('enter'); return { ok: true, reply: 'entered', data: {} }; },
    close: opts.close ?? (async (symbol: string) => { calls.push(`close:${symbol}`); return { ok: true, reply: `closed ${symbol}`, data: {} }; }),
    previewEnter: (planId: string) => ({ ok: true, preview: { symbol: 'BTCUSDT', planId, side: 'LONG' as const, qty: 1, riskPct: 1, sl: 99, tp1: 101, tp2: 102, tier: 'FULL' } }),
    previewClose: (symbol: string) => ({ symbol }),
    status: async () => { calls.push('status'); return { ok: true, reply: 'positions 0', data: {} }; },
    risk: async () => { calls.push('risk'); return { ok: true, reply: 'risk 0', data: {} }; }
  } as unknown as ExecuteService;
  const drafts = new DraftStore(() => now);
  const audits: Array<Record<string, unknown>> = [];
  const chat = new ChatService(ask, execute, drafts, async (_event, payload) => { audits.push(payload); });
  return { chat, drafts, calls, audits, advance: (ms: number) => { now += ms; } };
};

test('G-01: mode defaults to ask; invalid mode is rejected', () => {
  assert.equal(parseChatMode(undefined), 'ask');
  assert.equal(parseChatMode('ASK'), 'ask');
  assert.equal(parseChatMode('execute'), 'execute');
  assert.equal(parseChatMode('foo'), null);
});

test('G-01/G-02: ASK refuses write intent and never calls execute', async () => {
  const { chat, calls, audits } = setup();
  const response = await chat.handle('ask', 'đóng lệnh BNBUSDT');
  assert.equal(response.mode, 'ask');
  assert.equal(response.intent, 'refuse');
  assert.equal(calls.some((call) => call.startsWith('close:')), false);
  assert.ok(audits.some((entry) => entry.mode === 'ask' && entry.intent === 'refuse'));
});

test('G-01: ASK knowledge/data/external route correctly', async () => {
  const { chat, calls } = setup();
  const knowledge = await chat.handle('ask', '7 gate là gì?');
  assert.equal(knowledge.mode, 'ask');
  assert.equal(knowledge.intent, 'knowledge');
  assert.ok(knowledge.citations?.includes('src/rules/gates.ts:23'));

  await chat.handle('ask', 'BNB có đủ tốt để vào không');
  assert.ok(calls.includes('data'));

  await chat.handle('ask', 'tin gì đang tác động BTC');
  assert.ok(calls.includes('external'));
});

test('G-03: refusal policy blocks off-topic and vague predictions', () => {
  assert.equal(classifyIntent('thời tiết Hà Nội').intent, 'refuse');
  assert.equal(classifyIntent('giao thông hôm nay').intent, 'refuse');
  assert.equal(classifyIntent('bầu cử').intent, 'refuse');
  assert.equal(classifyIntent('1 tháng nữa BTC tăng bao nhiêu').intent, 'refuse');
  assert.equal(classifyIntent('bầu cử ảnh hưởng crypto').intent, 'external');
  assert.equal(classifyIntent('7 điều kiện đánh giá tín hiệu là gì').intent, 'knowledge');
  assert.equal(classifyIntent('BNB có đủ tốt để vào không').intent, 'data');
  assert.equal(classifyIntent('tin gì đang tác động BTC').intent, 'external');
});

test('G-04: knowledge answers cite file:line and refuse unknown topics', () => {
  const gates = answerKnowledge('7 gate là gì');
  assert.ok(gates.citations.some((citation) => citation.startsWith('src/rules/gates.ts:')));
  const cost = answerKnowledge('cost gate là gì');
  assert.ok(cost.citations.some((citation) => citation.startsWith('src/rules/rules.v2.json:')));
  const unknown = answerKnowledge('zzzzqqqq');
  assert.ok(unknown.answer.includes('Không có trong hệ thống'));
});

test('G-07: EXECUTE close creates a draft, confirm executes once', async () => {
  const { chat, calls } = setup();
  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  assert.equal(draft.mode, 'execute');
  assert.equal(draft.action, 'close');
  assert.ok(draft.draftId);
  assert.equal(calls.some((call) => call.startsWith('close:')), false);

  const first = await chat.confirm(draft.draftId!);
  assert.equal(first.ok, true);
  assert.equal(calls.filter((call) => call === 'close:BNBUSDT').length, 1);

  const second = await chat.confirm(draft.draftId!);
  assert.equal(second.ok, true);
  assert.equal(calls.filter((call) => call === 'close:BNBUSDT').length, 1);
});

test('G-07: draft expires and cannot execute', async () => {
  const { chat, drafts, calls, advance } = setup();
  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  advance(4 * 60_000);
  const result = await chat.confirm(draft.draftId!);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DRAFT_EXPIRED');
  assert.equal(calls.some((call) => call.startsWith('close:')), false);
  assert.ok(drafts.get(draft.draftId!));
});

test('G-07: EXECUTE system query is read-only and creates no draft', async () => {
  const { chat, calls } = setup();
  const result = await chat.handle('execute', 'đã mấy lệnh, lời lỗ');
  assert.equal(result.mode, 'execute');
  assert.equal(result.draftId, undefined);
  assert.ok(calls.includes('status'));
  assert.ok(calls.includes('risk'));
});

test('G-07: a failed execution releases the draft so it can be retried', async () => {
  let attempt = 0;
  const { chat, drafts, calls } = setup({
    close: async (symbol) => {
      calls.push(`close:${symbol}`);
      attempt += 1;
      if (attempt === 1) return { ok: false, code: 'CLOSE_FAILED', reply: 'close failed', data: {} };
      return { ok: true, reply: `closed ${symbol}`, data: {} };
    }
  });
  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  const first = await chat.confirm(draft.draftId!);
  assert.equal(first.ok, false);
  assert.equal(first.code, 'CLOSE_FAILED');
  assert.equal(drafts.get(draft.draftId!)?.status, 'pending');

  const retry = await chat.confirm(draft.draftId!);
  assert.equal(retry.ok, true);
  assert.equal(calls.filter((call) => call === 'close:BNBUSDT').length, 2);
  assert.equal(drafts.get(draft.draftId!)?.status, 'confirmed');
});

test('G-07: a thrown executor error releases the draft and never double-closes', async () => {
  const { chat, drafts, calls } = setup({
    close: async (symbol) => {
      calls.push(`close:${symbol}`);
      throw new Error('network down');
    }
  });
  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  const first = await chat.confirm(draft.draftId!);
  assert.equal(first.ok, false);
  assert.equal(first.code, 'EXECUTION_ERROR');
  assert.equal(drafts.get(draft.draftId!)?.status, 'pending');
});

test('G-07: concurrent confirms cannot place two orders', async () => {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { chat, calls } = setup({
    close: async (symbol) => {
      calls.push(`close:${symbol}`);
      await gate;
      return { ok: true, reply: `closed ${symbol}`, data: {} };
    }
  });
  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  const first = chat.confirm(draft.draftId!);
  const second = await chat.confirm(draft.draftId!);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'DRAFT_IN_PROGRESS');
  release?.();
  assert.equal((await first).ok, true);
  assert.equal(calls.filter((call) => call === 'close:BNBUSDT').length, 1);
});

test('G-07: EXECUTE plan is direct (no order) and /enter becomes a draft', async () => {
  const { chat, calls } = setup();
  const plan = await chat.handle('execute', '/plan BTCUSDT 12 long');
  assert.equal(plan.action, 'plan');
  assert.ok(calls.includes('plan'));

  const enter = await chat.handle('execute', '/enter pln_abc123');
  assert.equal(enter.action, 'enter');
  assert.ok(enter.draftId);
  assert.equal(calls.includes('enter'), false);
});
