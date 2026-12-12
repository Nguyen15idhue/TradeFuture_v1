import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpProvider, describeFetchError } from '../src/ai/provider.js';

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
