import test from 'node:test';
import assert from 'node:assert/strict';
import { createBinanceClient } from '../src/binance.js';

const kline = [0, '1', '2', '0.5', '1.5', '10', 60_000, '100', 5, '6', '60', '0'];

test('client builds the kline request with symbol and interval', async () => {
  let seen = '';
  const fetchImpl = (async (url: string) => {
    seen = String(url);
    return new Response(JSON.stringify([kline]), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

  const client = createBinanceClient({ baseUrl: 'https://example.test/', fetchImpl });
  const rows = await client.getKlines('BTCUSDT', '1h', { limit: 2 });
  assert.equal(rows.length, 1);
  assert.ok(seen.startsWith('https://example.test/fapi/v1/klines?'));
  assert.ok(seen.includes('symbol=BTCUSDT'));
  assert.ok(seen.includes('interval=1h'));
  assert.ok(seen.includes('limit=2'));
});

test('client returns exchange info', async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ symbols: [{ symbol: 'BTCUSDT' }] }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const client = createBinanceClient({ baseUrl: 'https://example.test', fetchImpl });
  const info = await client.getExchangeInfo();
  assert.equal(info.symbols[0]?.symbol, 'BTCUSDT');
});
