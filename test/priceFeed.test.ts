import test from 'node:test';
import assert from 'node:assert/strict';
import { PriceFeed } from '../src/stream/priceFeed.js';

class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 1;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  constructor(public readonly url: string) { FakeSocket.last = this; }
  close(): void { this.readyState = 3; this.onclose?.({}); }
  emit(payload: unknown): void { this.onmessage?.({ data: JSON.stringify(payload) }); }
}

test('price feed subscribes to aggTrade and exposes the real last trade', () => {
  const feed = new PriceFeed({ WebSocketImpl: FakeSocket as never, now: () => 1_000 });
  feed.start(['BTCUSDT']);
  const socket = FakeSocket.last!;
  assert.match(socket.url, /btcusdt@bookTicker/);
  assert.match(socket.url, /btcusdt@aggTrade/);

  socket.emit({ data: { e: 'bookTicker', s: 'BTCUSDT', b: '99.9', a: '100.1' } });
  assert.equal(feed.get('BTCUSDT')?.last, 100);
  assert.equal(feed.get('BTCUSDT')?.lastTradeTs, undefined);

  socket.emit({ data: { e: 'aggTrade', s: 'BTCUSDT', p: '100.42', T: 999 } });
  const quote = feed.get('BTCUSDT')!;
  assert.equal(quote.last, 100.42);
  assert.equal(quote.lastTradeTs, 999);
  // A later book tick must not overwrite the traded price with the mid.
  socket.emit({ data: { e: 'bookTicker', s: 'BTCUSDT', b: '100.4', a: '100.5' } });
  assert.equal(feed.get('BTCUSDT')?.last, 100.42);
  feed.stop();
});
