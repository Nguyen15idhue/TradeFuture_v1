import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpProvider, describeFetchError } from '../src/ai/provider.js';
import { config } from '../src/config.js';

test('AI connection failure keeps the undici cause instead of a bare "fetch failed"', async () => {
  const provider = createHttpProvider({
    baseUrl: 'http://host.docker.internal:8791/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async () => {
      const error = new TypeError('fetch failed');
      (error as Error & { cause?: unknown }).cause = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' };
      throw error;
    }
  });

  await assert.rejects(
    provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /host\.docker\.internal:8791/);
      assert.match(error.message, /ECONNREFUSED/);
      return true;
    }
  );
});

test('describeFetchError handles a missing cause and a plain error', () => {
  const error = new TypeError('fetch failed');
  (error as Error & { cause?: unknown }).cause = { code: 'ENOTFOUND' };
  assert.equal(describeFetchError(error, 'ai.local:8791'), 'ai.local:8791: ENOTFOUND');
  assert.equal(describeFetchError(new Error('boom')), 'boom');
});

test('HTTP errors stay distinguishable from connection errors', async () => {
  const provider = createHttpProvider({
    baseUrl: 'http://ai.local/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async () => new Response('{"error":"bad key"}', { status: 401 })
  });

  await assert.rejects(
    provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 401/);
      return true;
    }
  );
});

test('transient DNS failure is retried once (VPS EAI_AGAIN)', async () => {
  let calls = 0;
  const provider = createHttpProvider({
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new TypeError('fetch failed');
        (error as Error & { cause?: unknown }).cause = { code: 'EAI_AGAIN' };
        throw error;
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"answer":"ok"}' } }],
        usage: { prompt_tokens: 1, completion_tokens: 2 }
      }), { status: 200 });
    }
  });

  const result = await provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 });
  assert.equal(calls, 2);
  assert.equal(result.text, '{"answer":"ok"}');
});

test('an empty completion is retried once', async () => {
  let calls = 0;
  const provider = createHttpProvider({
    baseUrl: 'http://ai.local/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async () => {
      calls += 1;
      const content = calls === 1 ? '' : '{"answer":"ok"}';
      return new Response(JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 1, completion_tokens: 2 }
      }), { status: 200 });
    }
  });
  const result = await provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 });
  assert.equal(calls, 2);
  assert.equal(result.text, '{"answer":"ok"}');
});

test('connection refused is deterministic and not retried', async () => {
  let calls = 0;
  const provider = createHttpProvider({
    baseUrl: 'http://host.docker.internal:8791/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async () => {
      calls += 1;
      const error = new TypeError('fetch failed');
      (error as Error & { cause?: unknown }).cause = { code: 'ECONNREFUSED' };
      throw error;
    }
  });

  await assert.rejects(
    provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 }),
    /ECONNREFUSED/
  );
  assert.equal(calls, 1);
});

test('provider sends enough max_tokens for a full ticket (not 900)', async () => {
  let body: Record<string, unknown> = {};
  const provider = createHttpProvider({
    baseUrl: 'http://ai.local/v1',
    apiKey: 'test',
    model: 'test-model',
    fetchImpl: async (_url, init) => {
      body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      }), { status: 200 });
    }
  });

  await provider.complete({ system: 's', user: 'u', model: 'm', timeoutMs: 1_000 });
  assert.equal(body.max_tokens, config.ai.maxTokens);
  assert.ok(Number(body.max_tokens) >= 2_000);
});
