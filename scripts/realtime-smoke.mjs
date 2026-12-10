/**
 * F-08: realtime smoke test without Docker/MySQL.
 *
 * Serves the built UI and a mock API/SSE endpoint, then verifies:
 *  - two tabs receive an alert pushed over SSE without reloading;
 *  - the client reconnects after the stream is killed;
 *  - a replayed alert is deduped (appears once).
 *
 * Run: node scripts/realtime-smoke.mjs
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve('public');
const port = Number(process.env.REALTIME_PORT ?? 4175);
const base = `http://127.0.0.1:${port}`;
const now = () => Date.now();
const alerts = [];
const sseClients = new Set();
let alertSeq = 0;

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

const json = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const snapshot = () => ({
  ts: now(),
  sourceTs: { price: now(), positions: now(), alerts: alerts[0]?.ts ?? now() },
  watchlist: [{ symbol: 'BTCUSDT', bid: 99.99, ask: 100.01, last: 100, ts: now() }],
  positions: [],
  alerts,
  slowVersion: 1,
  killSwitch: { enabled: false, reason: '' }
});

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', base);
  if (url.pathname === '/api/stream') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    send(res, 'ready', { ts: now(), dataEnv: 'prod', execEnv: 'demo', tickMs: 1000, killSwitch: { enabled: false, reason: '' } });
    sseClients.add(res);
    const timer = setInterval(() => send(res, 'snapshot', snapshot()), 1000);
    req.on('close', () => { clearInterval(timer); sseClients.delete(res); });
    return;
  }
  if (url.pathname === '/test/alert') {
    alertSeq += 1;
    const alert = {
      id: `test-${alertSeq}`, ts: now(), env: 'demo', severity: 'warn', kind: 'SWEEP_RECLAIM',
      symbol: 'BTCUSDT', message: url.searchParams.get('title') ?? `Realtime-${alertSeq}`, payload: {}, ackAt: null
    };
    alerts.unshift(alert);
    for (const client of sseClients) send(client, 'alert', alert);
    json(res, { ok: true, alert });
    return;
  }
  if (url.pathname === '/test/kill-stream') {
    for (const client of sseClients) client.end();
    sseClients.clear();
    json(res, { ok: true, killed: true });
    return;
  }
  if (url.pathname === '/api/health') return json(res, { ok: true, db: 'ok', env: 'development', dataEnv: 'prod', execEnv: 'demo', ts: now() });
  if (url.pathname === '/api/universe') {
    const at = now();
    return json(res, {
      at, dataEnv: 'prod', execEnv: 'demo',
      data: { counts: { crypto: 1, tradfi: 0, total: 1 }, at, asOf: at, stale: false },
      exec: { counts: { crypto: 1, tradfi: 0, total: 1 }, at, asOf: at, stale: false },
      diff: { missingInExec: [], missingInData: [], filterChanged: [], contractTypeChanged: [] }
    });
  }
  if (url.pathname === '/api/risk') return json(res, { ok: true, reply: '', data: { asOf: now(), stale: false, usedRiskPct: 0, remainingRiskPct: 3, positions: 0, equity: 4855, plans: [] } });
  if (url.pathname === '/api/alerts') return json(res, { at: now(), asOf: now(), stale: false, alerts });
  if (url.pathname === '/api/status') return json(res, { ok: true, reply: '', data: { asOf: now(), stale: false, positions: [], algos: [], plans: [] } });
  if (url.pathname === '/api/analytics') return json(res, { at: now(), trades: 0, metrics: { n: 0, winRate: 0, avgR: 0, pf: 0, maxDD: 0, tp1HitRate: 0, slRate: 0, avgSlippagePct: 0 }, byClass: [], byHorizon: [], byPlaybook: [] });
  if (url.pathname === '/api/scan') return json(res, { ok: true, reply: '', data: { asOf: now(), stale: false, scanned: 0, total: 0, rows: [] } });
  if (url.pathname === '/api/ops/monitor') return json(res, { at: now(), killSwitch: { enabled: false, reason: '' }, monitor: { running: false, lastTickAt: 0 }, plans: 0 });
  if (url.pathname === '/api/ops/ai-metrics') return json(res, { at: now(), summary: { count: 0, errors: 0, fallbackRate: 0, p50Ms: 0, p95Ms: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, dailyCostUsd: 0 }, overBudget: false, samples: [] });
  if (url.pathname === '/api/ops/env-diff') return json(res, { diff: { missingInExec: [], missingInData: [], filterChanged: [], contractTypeChanged: [] } });
  if (url.pathname === '/api/journal') return json(res, { at: now(), count: 0, entries: [] });

  const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    const body = await readFile(path.join(root, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(body);
  }
});

await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
const makePage = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(() => localStorage.setItem('copilot.controlToken', 'test-token'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Tổng quan' }).waitFor({ timeout: 15_000 });
  await page.evaluate(() => { window.__mcMarker = 'alive'; });
  return page;
};

const result = { ok: false, errors };
try {
  const tabA = await makePage();
  const tabB = await makePage();

  await fetch(`${base}/test/alert?title=Realtime-A`);
  await tabA.getByText('Realtime-A').first().waitFor({ timeout: 5000 });
  await tabB.getByText('Realtime-A').first().waitFor({ timeout: 5000 });
  result.noReload = await tabA.evaluate(() => window.__mcMarker) === 'alive' && await tabB.evaluate(() => window.__mcMarker) === 'alive';

  await fetch(`${base}/test/kill-stream`);
  await tabA.getByText(/Mất kết nối realtime/).waitFor({ timeout: 5000 });
  await tabA.getByText(/Mất kết nối realtime/).waitFor({ state: 'detached', timeout: 10_000 });
  await fetch(`${base}/test/alert?title=Realtime-C`);
  await tabA.getByText('Realtime-C').first().waitFor({ timeout: 5000 });
  result.reconnectDeduped = await tabA.getByText('Realtime-C').count() === 1;

  result.viewports = {};
  for (const width of [1440, 768, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('copilot.controlToken', 'test-token'));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Tổng quan' }).waitFor({ timeout: 15_000 });
    result.viewports[width] = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await page.close();
  }

  result.ok = result.noReload && result.reconnectDeduped
    && Object.values(result.viewports).every(Boolean)
    && errors.length === 0;
  result.alertCount = await tabA.getByText(/Realtime-/).count();
} catch (error) {
  result.errors.push(String(error));
} finally {
  console.log(JSON.stringify(result));
  await browser.close();
  server.close();
}
if (!result.ok) process.exit(1);
