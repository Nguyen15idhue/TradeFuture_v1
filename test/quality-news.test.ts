import test from 'node:test';
import assert from 'node:assert/strict';
import { checkQuality, gapAlerts } from '../src/quality.js';
import { NewsCalendar, fetchNews, parseRss } from '../src/collectors/news.js';

const NOW = Date.parse('2026-12-09T00:00:00Z');

test('checkQuality passes a fresh complete snapshot', () => {
  const result = checkQuality({
    symbol: 'BTCUSDT', priceTs: NOW - 1000, now: NOW, freshnessMs: 60_000,
    hasDepth: true, depthTs: NOW - 1000, hasFunding: true, fundingTs: NOW - 1000,
    hasOi: true, oiTs: NOW - 1000, serverSkewMs: 100
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.flags, []);
});

test('checkQuality blocks stale price and missing data', () => {
  const result = checkQuality({
    symbol: 'BTCUSDT', priceTs: NOW - 120_000, now: NOW, freshnessMs: 60_000,
    hasDepth: false, hasFunding: false, hasOi: false
  });
  assert.equal(result.ok, false);
  assert.ok(result.flags.includes('stale_price'));
  assert.ok(result.flags.includes('missing_depth'));
  assert.ok(result.flags.includes('missing_funding'));
  assert.ok(result.flags.includes('missing_oi'));
});

test('checkQuality rejects present sources with missing or future timestamps', () => {
  const missing = checkQuality({
    symbol: 'BTCUSDT', priceTs: NOW, now: NOW,
    hasDepth: true, hasFunding: true, fundingTs: NOW, hasOi: true
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.flags.includes('missing_depth_ts'));
  assert.ok(missing.flags.includes('missing_oi_ts'));

  const future = checkQuality({
    symbol: 'BTCUSDT', priceTs: NOW + 10_000, now: NOW,
    hasDepth: true, depthTs: NOW, hasFunding: true, fundingTs: NOW, hasOi: true, oiTs: NOW
  });
  assert.equal(future.ok, false);
  assert.ok(future.flags.includes('future_price'));
});

test('checkQuality flags clock skew', () => {
  const result = checkQuality({
    symbol: 'BTCUSDT', priceTs: NOW, now: NOW, hasDepth: true, depthTs: NOW,
    hasFunding: true, fundingTs: NOW, hasOi: true, oiTs: NOW, serverSkewMs: 5000
  });
  assert.ok(result.flags.includes('clock_skew'));
});

test('gapAlerts builds warn payloads', () => {
  const alerts = gapAlerts('BTCUSDT', [{ from: 1000, to: 2000 }]);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.kind, 'data_gap');
  assert.equal(alerts[0]?.symbol, 'BTCUSDT');
});

test('parseRss extracts timestamped items', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>Bitcoin ETF inflows</title><pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate><link>https://x/1</link></item>
    <item><title>Ethereum upgrade</title><pubDate>Wed, 09 Dec 2026 09:00:00 GMT</pubDate><link>https://x/2</link></item>
  </channel></rss>`;
  const items = parseRss(xml, 'coindesk', NOW);
  assert.equal(items.length, 2);
  assert.equal(items[0]?.title, 'Ethereum upgrade');
  assert.equal(items[0]?.source, 'coindesk');
  assert.ok((items[0]?.ts ?? 0) > (items[1]?.ts ?? 0));
});

test('parseRss skips headlines without a valid timestamp', () => {
  const xml = '<rss><channel>'
    + '<item><title>undated rumor</title><link>https://x/0</link></item>'
    + '<item><title>dated news</title><pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate></item>'
    + '</channel></rss>';
  const items = parseRss(xml, 'test', NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, 'dated news');
});

test('NewsCalendar flags headlines within ±15 minutes', () => {
  const calendar = new NewsCalendar();
  calendar.add({ id: 'a', title: 'big news', ts: NOW, source: 'test' });
  assert.equal(calendar.isRisk(NOW + 10 * 60_000), true);
  assert.equal(calendar.isRisk(NOW + 20 * 60_000), false);
  calendar.prune(NOW + 2 * 86_400_000);
  assert.equal(calendar.list().length, 0);
});

test('fetchNews parses RSS through an injected fetch', async () => {
  const xml = '<rss><channel><item><title>X</title><pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>';
  const fetchImpl = (async () => new Response(xml, { status: 200 })) as unknown as typeof fetch;
  const items = await fetchNews('https://example.test/rss', 'test', fetchImpl, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, 'X');
});
