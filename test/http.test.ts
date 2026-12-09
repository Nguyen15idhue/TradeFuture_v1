import test from 'node:test';
import assert from 'node:assert/strict';
import { BinanceApiError, CircuitBreaker, fetchJson } from '../src/util/http.js';
import { maskUrl, redact } from '../src/util/logger.js';

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('fetchJson retries 429 and then succeeds', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return calls === 1 ? jsonResponse(429, { code: -1003, msg: 'too many' }, { 'retry-after': '0' }) : jsonResponse(200, { ok: true });
  }) as typeof fetch;

  const result = await fetchJson<{ ok: boolean }>('https://example.test', { fetchImpl, sleep: async () => {}, retries: 2 });
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
});

test('fetchJson maps -4120 to a friendly error', async () => {
  const fetchImpl = (async () => jsonResponse(400, { code: -4120, msg: 'Order type not supported' })) as typeof fetch;
  await assert.rejects(
    () => fetchJson('https://example.test', { fetchImpl, retries: 0 }),
    (error: unknown) => {
      assert.ok(error instanceof BinanceApiError);
      assert.equal(error.code, -4120);
      assert.match(error.message, /algoOrder/);
      return true;
    }
  );
});

test('fetchJson does not retry permanent errors', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return jsonResponse(400, { code: -1102, msg: 'mandatory parameter missing' });
  }) as typeof fetch;
  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl, retries: 3 }));
  assert.equal(calls, 1);
});

test('circuit breaker opens after threshold and recovers after cooldown', () => {
  const breaker = new CircuitBreaker(2, 1000);
  assert.equal(breaker.canPass(0), true);
  breaker.recordFailure(10);
  assert.equal(breaker.canPass(20), true);
  breaker.recordFailure(30);
  assert.equal(breaker.canPass(40), false);
  assert.equal(breaker.canPass(1030), true);
  breaker.recordSuccess();
  assert.equal(breaker.canPass(1040), true);
});

test('fetchJson records exhausted transient failures and blocks when the breaker opens', async () => {
  const breaker = new CircuitBreaker(2, 60_000);
  const failing = (async () => jsonResponse(503, { msg: 'down' })) as typeof fetch;

  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl: failing, retries: 0, breaker }));
  assert.equal(breaker.canPass(Date.now()), true);
  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl: failing, retries: 0, breaker }));
  assert.equal(breaker.canPass(Date.now()), false);

  let calls = 0;
  const counting = (async () => { calls += 1; return jsonResponse(200, { ok: true }); }) as typeof fetch;
  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl: counting, retries: 0, breaker }));
  assert.equal(calls, 0);
});

test('permanent Binance errors do not trip the breaker', async () => {
  const breaker = new CircuitBreaker(2, 60_000);
  const permanent = (async () => jsonResponse(400, { code: -1102, msg: 'bad param' })) as typeof fetch;
  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl: permanent, retries: 0, breaker }));
  await assert.rejects(() => fetchJson('https://example.test', { fetchImpl: permanent, retries: 0, breaker }));
  assert.equal(breaker.canPass(Date.now()), true);
});

test('redact hides secret-looking keys', () => {
  const safe = redact({ apiKey: 'abc', nested: { password: 'p', ok: 1 }, list: [{ token: 't' }] }) as Record<string, unknown>;
  assert.equal(safe.apiKey, '****');
  assert.equal((safe.nested as Record<string, unknown>).password, '****');
  assert.equal((safe.nested as Record<string, unknown>).ok, 1);
  assert.equal(((safe.list as Array<Record<string, unknown>>)[0]).token, '****');
  // Numeric token counters are metrics, not secrets.
  const counters = redact({ tokensIn: 1234, tokensOut: 56, apiKey: 'secret' }) as Record<string, unknown>;
  assert.equal(counters.tokensIn, 1234);
  assert.equal(counters.tokensOut, 56);
  assert.equal(counters.apiKey, '****');
});

test('maskUrl hides token query values', () => {
  assert.equal(maskUrl('/api/universe?token=secret123&x=1'), '/api/universe?token=****&x=1');
  assert.equal(maskUrl('/api/universe?x=1'), '/api/universe?x=1');
});
