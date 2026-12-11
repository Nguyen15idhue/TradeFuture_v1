import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatService, parseChatMode } from '../src/chat/chatService.js';
import { AgentService, type AgentOptions } from '../src/chat/agent.js';
import { DraftStore } from '../src/chat/drafts.js';
import type { AiProvider, AiRequest, AiResponse } from '../src/ai/provider.js';
import type { AgentTool } from '../src/chat/tools.js';
import type { ExecuteService } from '../src/chat/executeService.js';
import type { ChatHistoryStore } from '../src/chat/history.js';

/** Deterministic provider: each call returns the next scripted JSON. */
class ScriptProvider implements AiProvider {
  readonly name = 'script';
  calls = 0;
  constructor(private readonly scripts: string[]) {}
  async complete(_request: AiRequest): Promise<AiResponse> {
    const text = this.scripts[this.calls] ?? JSON.stringify({ thought: 'done', answer: 'Hết kịch bản.' });
    this.calls += 1;
    return { text, model: 'script', latencyMs: 1, tokensIn: 1, tokensOut: 1 };
  }
}

const fakeHistory = () => ({
  messages: async () => [],
  summary: async () => '',
  append: async () => {},
  sessions: async () => [],
  setSummary: async () => {}
} as unknown as ChatHistoryStore);

const echoTool = (name: string, result: { summary: string; data?: unknown; citations?: string[]; warnings?: string[] }): AgentTool => ({
  name,
  description: `${name} test tool`,
  parameters: { type: 'object', properties: {} },
  async run() { return { ok: true, ...result }; }
});

const baseTools = (): AgentTool[] => [
  echoTool('knowledge_search', { summary: '7 gate: data/trend4/flow3/cost/reach/rr/corr', citations: ['src/rules/gates.ts:14'] }),
  echoTool('external_search', { summary: 'tin: BTC ETF outflow (example.test)', citations: ['https://example.test'] }),
  echoTool('positions', { summary: 'positions 0 | algos 0', data: { positions: [] } }),
  echoTool('risk', { summary: 'risk dùng 1.05%/3% | lệnh 3/4' })
];

const makeAgent = (scripts: string[], extra: AgentTool[] = []): AgentService => {
  const options: AgentOptions = {
    provider: new ScriptProvider(scripts),
    model: 'script',
    askTools: [...baseTools(), ...extra.filter((tool) => !tool.write)],
    executeTools: [...baseTools(), ...extra],
    timeoutMs: 2_000,
    maxSteps: 4
  };
  return new AgentService(options);
};

const makeChat = (agent: AgentService, execute: Partial<ExecuteService>, drafts = new DraftStore()) => {
  return new ChatService(agent, execute as ExecuteService, drafts, fakeHistory(), async () => {});
};

test('G-01: mode defaults to ask; invalid mode is rejected', () => {
  assert.equal(parseChatMode(undefined), 'ask');
  assert.equal(parseChatMode('ASK'), 'ask');
  assert.equal(parseChatMode('execute'), 'execute');
  assert.equal(parseChatMode('foo'), null);
});

test('agent: ASK model cannot reach a write tool even when it asks for one', async () => {
  const writeTool: AgentTool = {
    name: 'create_close_draft',
    description: 'tạo draft đóng',
    parameters: { type: 'object', properties: { symbol: { type: 'string' } } },
    write: true,
    async run() { return { ok: true, summary: 'draft created', data: { draftId: 'drf_x' } }; }
  };
  const agent = makeAgent([
    JSON.stringify({ thought: 'đóng lệnh', tool: 'create_close_draft', args: { symbol: 'BNBUSDT' } }),
    JSON.stringify({ thought: 'tool không tồn tại', answer: 'ASK chỉ đọc. Chuyển sang EXECUTE để đóng lệnh (cần xác nhận 2 bước).' })
  ], [writeTool]);
  const chat = makeChat(agent, {});
  const result = await chat.handle('ask', 'đóng lệnh BNBUSDT');
  assert.equal(result.mode, 'ask');
  assert.ok(result.answer?.includes('ASK chỉ đọc'), String(result.answer));
  assert.equal(result.draftId, undefined);
});

test('agent: model picks knowledge tool, then answers with its citations', async () => {
  const agent = makeAgent([
    JSON.stringify({ thought: 'cần docs', tool: 'knowledge_search', args: { query: '7 gate' } }),
    JSON.stringify({ thought: 'đã có', answer: '7 gate gồm data, trend4, flow3, cost, reach, rr, corr.', citations: ['src/rules/gates.ts:14'] })
  ]);
  const chat = makeChat(agent, {});
  const result = await chat.handle('ask', '7 gate là gì?');
  assert.equal(result.intent, 'agent');
  assert.ok(result.answer?.includes('data, trend4'));
  assert.deepEqual(result.citations, ['src/rules/gates.ts:14']);
  assert.deepEqual(result.tools, ['knowledge_search']);
});

test('agent: model can call multiple tools in one turn (scan then risk)', async () => {
  const agent = makeAgent([
    JSON.stringify({ thought: 'xem vị thế', tool: 'positions', args: {} }),
    JSON.stringify({ thought: 'xem risk', tool: 'risk', args: {} }),
    JSON.stringify({ thought: 'đủ', answer: 'Bạn đang có 0 vị thế, risk dùng 1.05%/3%.' })
  ]);
  const chat = makeChat(agent, {});
  const result = await chat.handle('ask', 'tôi đang có lệnh nào?');
  assert.deepEqual(result.tools, ['positions', 'risk']);
  assert.ok(result.answer?.includes('1.05%'));
});

test('agent: unknown tool is rejected and the model gets a correction', async () => {
  const agent = makeAgent([
    JSON.stringify({ thought: 'thử', tool: 'place_order', args: {} }),
    JSON.stringify({ thought: 'không có quyền', answer: 'Tôi không thể đặt lệnh.' })
  ]);
  const chat = makeChat(agent, {});
  const result = await chat.handle('ask', 'đặt lệnh BTCUSDT');
  assert.equal(result.answer, 'Tôi không thể đặt lệnh.');
});

test('agent: malformed JSON is treated as the final answer, not an infinite loop', async () => {
  const agent = makeAgent(['Đây là câu trả lời thẳng, không JSON.']);
  const chat = makeChat(agent, {});
  const result = await chat.handle('ask', 'chào');
  assert.ok(result.answer?.includes('câu trả lời thẳng'));
});

test('G-07: EXECUTE draft then confirm executes exactly once', async () => {
  const writeTool: AgentTool = {
    name: 'create_close_draft',
    description: 'tạo draft đóng',
    parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
    write: true,
    async run(args) {
      const symbol = String(args.symbol);
      const draft = drafts.create('close', { symbol });
      return { ok: true, summary: `draft ${symbol}`, data: { draftId: draft.id, action: 'close', preview: { symbol } } };
    }
  };
  const drafts = new DraftStore();
  let closed = 0;
  const execute = {
    close: async (symbol: string) => { closed += 1; return { ok: true, reply: `closed ${symbol}`, data: {} }; },
    enter: async () => ({ ok: true, reply: 'entered', data: {} })
  } as unknown as ExecuteService;
  const agent = makeAgent([
    JSON.stringify({ thought: 'tạo draft', tool: 'create_close_draft', args: { symbol: 'BNBUSDT' } }),
    JSON.stringify({ thought: 'xong', answer: 'Đã tạo draft đóng BNBUSDT. Bấm Xác nhận để gửi.' })
  ], [writeTool]);
  const chat = makeChat(agent, execute, drafts);

  const draft = await chat.handle('execute', 'đóng lệnh BNBUSDT');
  assert.ok(draft.draftId);
  assert.equal(closed, 0, 'draft must not execute by itself');
  const first = await chat.confirm(draft.draftId!);
  assert.equal(first.ok, true);
  assert.equal(closed, 1);
  const second = await chat.confirm(draft.draftId!);
  assert.equal(second.ok, true);
  assert.equal(closed, 1, 'confirm twice must not double close');
});

test('G-07: draft expires and never executes', async () => {
  let now = 1_000_000;
  const drafts = new DraftStore(() => now);
  const draft = drafts.create('close', { symbol: 'BNBUSDT' });
  now += 4 * 60_000;
  let closed = 0;
  const chat = makeChat(makeAgent([]), { close: async () => { closed += 1; return { ok: true, reply: 'x', data: {} }; } }, drafts);
  const result = await chat.confirm(draft.id);
  assert.equal(result.code, 'DRAFT_EXPIRED');
  assert.equal(closed, 0);
});

test('G-07: failed execution releases the draft so it can be retried', async () => {
  let attempts = 0;
  const drafts = new DraftStore();
  const draft = drafts.create('close', { symbol: 'BNBUSDT' });
  const chat = makeChat(makeAgent([]), {
    close: async () => {
      attempts += 1;
      return attempts === 1
        ? { ok: false, code: 'CLOSE_FAILED', reply: 'close failed', data: {} }
        : { ok: true, reply: 'closed', data: {} };
    }
  }, drafts);
  const first = await chat.confirm(draft.id);
  assert.equal(first.ok, false);
  assert.equal(drafts.get(draft.id)?.status, 'pending');
  const second = await chat.confirm(draft.id);
  assert.equal(second.ok, true);
  assert.equal(attempts, 2);
});

test('G-07: thrown executor error releases the draft and never double-closes', async () => {
  const drafts = new DraftStore();
  const draft = drafts.create('close', { symbol: 'BNBUSDT' });
  const chat = makeChat(makeAgent([]), {
    close: async () => { throw new Error('network down'); }
  }, drafts);
  const result = await chat.confirm(draft.id);
  assert.equal(result.code, 'EXECUTION_ERROR');
  assert.equal(drafts.get(draft.id)?.status, 'pending');
});

test('G-07: concurrent confirms cannot place two orders', async () => {
  const drafts = new DraftStore();
  const draft = drafts.create('close', { symbol: 'BNBUSDT' });
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const chat = makeChat(makeAgent([]), {
    close: async () => { calls += 1; await gate; return { ok: true, reply: 'closed', data: {} }; }
  }, drafts);
  const first = chat.confirm(draft.id);
  const second = await chat.confirm(draft.id);
  assert.equal(second.code, 'DRAFT_IN_PROGRESS');
  release?.();
  assert.equal((await first).ok, true);
  assert.equal(calls, 1);
});
