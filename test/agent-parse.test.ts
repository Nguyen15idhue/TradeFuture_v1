import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentService } from '../src/chat/agent.js';
import type { AiProvider, AiResponse } from '../src/ai/provider.js';
import type { AgentTool } from '../src/chat/tools.js';

const provider = (text: string): AiProvider => ({
  name: 'test',
  async complete(): Promise<AiResponse> {
    return { text, model: 'test', latencyMs: 0, tokensIn: 0, tokensOut: 0 };
  }
});

const run = (text: string) => new AgentService({
  provider: provider(text),
  model: 'test',
  askTools: [],
  executeTools: [],
  timeoutMs: 1_000,
  maxSteps: 1
}).run({ mode: 'ask', message: 'test', history: [] });

test('valid JSON answer is unwrapped', async () => {
  const text = JSON.stringify({ thought: 'x', answer: '## Kèo\n\n| Entry | SL |\n|---|---|\n| 1 | 2 |' });
  const result = await run(text);
  assert.match(result.answer, /^## Kèo/);
  assert.match(result.answer, /\| Entry \| SL \|/);
  assert.equal(result.answer.includes('{"thought"'), false);
});

test('plain Markdown final answer is passed through', async () => {
  const text = '## Kèo\n\n**MUUSDT LONG**\n\n- Entry: 1\n- SL: 2';
  const result = await run(text);
  assert.match(result.answer, /^## Kèo/);
  assert.match(result.answer, /\*\*MUUSDT LONG\*\*/);
});

test('truncated JSON answer is salvaged instead of showing the raw object', async () => {
  const text = '{"thought":"x","answer":"**Kèo tốt nhất 4h: MUUSDT LONG**\\n\\n## Ticket\\n| Entry | SL |\\n|---|---|\\n| 1 | 2 |\\n\\n## Vì sao\\n- lý do';
  const result = await run(text);
  assert.match(result.answer, /Kèo tốt nhất 4h/);
  assert.match(result.answer, /## Ticket/);
  assert.equal(result.answer.startsWith('{"thought"'), false);
  assert.ok(result.answer.includes('\n'));
});

test('literal newlines inside a JSON string are repaired', async () => {
  const text = '{"thought":"x","answer":"line1\nline2"}';
  const result = await run(text);
  assert.equal(result.answer, 'line1\nline2');
});

test('an empty model response is retried once', async () => {
  let calls = 0;
  const emptyThenAnswer: AiProvider = {
    name: 'test',
    async complete(): Promise<AiResponse> {
      calls += 1;
      const text = calls === 1 ? '' : '## Kèo\n\n**X**';
      return { text, model: 'test', latencyMs: 0, tokensIn: 0, tokensOut: 0 };
    }
  };
  const service = new AgentService({
    provider: emptyThenAnswer,
    model: 'test',
    askTools: [],
    executeTools: [],
    timeoutMs: 1_000,
    maxSteps: 1
  });
  const result = await service.run({ mode: 'ask', message: 'test', history: [] });
  assert.equal(calls, 2);
  assert.match(result.answer, /## Kèo/);
});

test('two tool calls in one model turn are executed one per step', async () => {
  const calls: string[] = [];
  const tool: AgentTool = {
    name: 'rank_plans',
    description: 'test',
    parameters: {},
    async run(args) {
      calls.push(JSON.stringify(args));
      return { ok: true, summary: 'ok' };
    }
  };
  let turn = 0;
  const multiProvider: AiProvider = {
    name: 'test',
    async complete(): Promise<AiResponse> {
      turn += 1;
      const text = turn <= 2
        ? '{"tool":"rank_plans","args":{"hours":8}}\n{"tool":"rank_plans","args":{"hours":12}}'
        : '## Kèo\n\n**X**';
      return { text, model: 'test', latencyMs: 0, tokensIn: 0, tokensOut: 0 };
    }
  };
  const service = new AgentService({
    provider: multiProvider,
    model: 'test',
    askTools: [tool],
    executeTools: [tool],
    timeoutMs: 1_000,
    maxSteps: 4
  });
  const result = await service.run({ mode: 'ask', message: 'test', history: [] });
  assert.deepEqual(calls, ['{"hours":8}', '{"hours":12}']);
  assert.match(result.answer, /^## Kèo/);
});
