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

const readBody = (req) => new Promise((resolve) => {
  let data = '';
  req.on('data', (chunk) => { data += chunk; });
  req.on('end', () => {
    try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
  });
});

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
  if (url.pathname === '/api/ops/monitor') return json(res, { at: now(), killSwitch: { enabled: false, reason: '' }, monitor: { running: false, lastTickAt: 0 }, states: [], plans: 0 });
  if (url.pathname === '/api/ops/ai-metrics') return json(res, { at: now(), summary: { count: 0, errors: 0, fallbackRate: 0, p50Ms: 0, p95Ms: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, dailyCostUsd: 0 }, overBudget: false, samples: [] });
  if (url.pathname === '/api/ops/env-diff') return json(res, { diff: { missingInExec: [], missingInData: [], filterChanged: [], contractTypeChanged: [] } });
  if (url.pathname === '/api/journal') return json(res, { at: now(), count: 0, entries: [] });
  if (url.pathname === '/api/chat') {
    const body = await readBody(req);
    const message = String(body.message ?? '');
    if (body.mode === 'ask') {
      if (/đóng lệnh/i.test(message)) return json(res, { mode: 'ask', intent: 'agent', answer: 'ASK chỉ đọc. Chuyển sang EXECUTE.', citations: [] });
      return json(res, { mode: 'ask', intent: 'agent', answer: '7 gate...', citations: ['src/rules/gates.ts:23'] });
    }
    if (/đóng lệnh/i.test(message)) {
      return json(res, { mode: 'execute', intent: 'agent', action: 'close', draftId: 'drf_test', preview: { symbol: 'BNBUSDT' }, reply: 'Đã tạo draft đóng BNBUSDT.' });
    }
    return json(res, { mode: 'execute', intent: 'agent', reply: 'positions 0', data: {} });
  }
  if (url.pathname === '/api/chat/stream') {
    const body = await readBody(req);
    const message = String(body.message ?? '');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('open', { ts: now(), sessionId: body.sessionId ?? 'default', mode: body.mode });
    send('stage', { phase: 'thinking', label: 'Đang suy nghĩ…', ts: now() });
    send('reasoning', { text: 'Cần tra rule trước.', ts: now() });
    send('tool_call', { name: 'knowledge_search', args: { query: '7 gate' }, ts: now() });
    send('tool_result', { name: 'knowledge_search', ok: true, summary: '7 gate: data/trend4/flow3/cost/reach/rr/corr', ms: 3, ts: now() });
    let response;
    if (body.mode === 'ask') {
      response = /đóng lệnh/i.test(message)
        ? { mode: 'ask', intent: 'agent', answer: 'ASK chỉ đọc. Chuyển sang EXECUTE.', citations: [] }
        : { mode: 'ask', intent: 'agent', answer: '7 gate...', citations: ['src/rules/gates.ts:23'] };
    } else if (/đóng lệnh/i.test(message)) {
      response = { mode: 'execute', intent: 'agent', action: 'close', draftId: 'drf_test', preview: { symbol: 'BNBUSDT' }, reply: 'Đã tạo draft đóng BNBUSDT.' };
    } else {
      response = { mode: 'execute', intent: 'agent', reply: 'positions 0', data: {} };
    }
    send('stage', { phase: 'answering', label: 'Đang trả lời…', ts: now() });
    send('delta', { text: String(response.answer ?? response.reply ?? ''), ts: now() });
    send('done', { response, phase: 'done', label: 'Xong', ts: now() });
    return res.end();
  }
  if (url.pathname === '/api/chat/sessions') return json(res, { at: now(), sessions: [{ id: 'mock-session', title: 'Phiên mock', messages: 2, createdAt: now() - 60_000, updatedAt: now() }] });
  if (url.pathname.startsWith('/api/chat/sessions/')) return json(res, { at: now(), messages: [] });
  if (url.pathname === '/api/chat/confirm') return json(res, { mode: 'execute', ok: true, reply: 'closed BNBUSDT' });
  if (url.pathname === '/api/chat/cancel') return json(res, { mode: 'execute', ok: true, reply: 'cancelled' });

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
  result.alertLabel = await tabB.getByText('Quét & reclaim').count() > 0;
  result.alertTitles = await tabB.locator('.alert-item__title').allTextContents();
  if (result.alertLabel) {
    await tabB.getByText('Quét & reclaim').first().click();
    await tabB.getByRole('heading', { name: /Nhật ký/ }).waitFor({ timeout: 10_000 });
    result.journalOpen = true;
  } else {
    result.journalOpen = false;
  }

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

  await tabA.locator('.rail__item[data-label="Copilot"]').click();
  await tabA.getByRole('heading', { name: 'Copilot' }).waitFor({ timeout: 10_000 });
  const askPlaceholder = (await tabA.getByLabel('Tin nhắn').getAttribute('placeholder')) ?? '';
  await tabA.getByRole('tab', { name: /EXECUTE/ }).click();
  const execPlaceholder = (await tabA.getByLabel('Tin nhắn').getAttribute('placeholder')) ?? '';
  const execSuggestion = await tabA.getByRole('button', { name: /Tạo plan|\/plan/i }).count();
  await tabA.reload({ waitUntil: 'domcontentloaded' });
  await tabA.waitForTimeout(800);
  // Routing now restores the current page; only click the rail if the reload
  // actually landed on the overview.
  if (await tabA.getByRole('heading', { level: 1, name: 'Tổng quan' }).count()) {
    await tabA.locator('.rail__item[data-label="Copilot"]').click();
  }
  await tabA.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });
  const modePersisted = await tabA.getByRole('tab', { name: /EXECUTE/ }).getAttribute('aria-selected') === 'true';

  await tabA.getByRole('tab', { name: /ASK/ }).click();
  await tabA.getByLabel('Tin nhắn').fill('đóng lệnh BNBUSDT');
  await tabA.getByRole('button', { name: 'Gửi' }).click();
  await tabA.getByText(/ASK chỉ đọc/).first().waitFor({ timeout: 5000 });
  const askConfirmButtons = await tabA.getByRole('button', { name: 'Xác nhận', exact: true }).count();

  await tabA.getByRole('tab', { name: /EXECUTE/ }).click();
  await tabA.getByLabel('Tin nhắn').fill('đóng lệnh BNBUSDT');
  await tabA.getByRole('button', { name: 'Gửi' }).click();
  await tabA.getByText(/Xác nhận close/).first().waitFor({ timeout: 5000 });
  const execConfirmButtons = await tabA.getByRole('button', { name: 'Xác nhận', exact: true }).count();
  result.chat = { askPlaceholder, execPlaceholder, execSuggestion, modePersisted, askConfirmButtons, execConfirmButtons };
  result.chatOk = askPlaceholder.includes('Hỏi')
    && execPlaceholder.includes('/plan')
    && execSuggestion >= 1
    && modePersisted
    && askConfirmButtons === 0
    && execConfirmButtons === 1;

  await tabA.getByRole('button', { name: 'Chuyển sang nền tối' }).click();
  result.darkMode = await tabA.evaluate(() => document.documentElement.dataset.theme === 'dark');
  await tabA.getByRole('button', { name: 'Chuyển sang nền sáng' }).click();

  result.ok = result.noReload && result.reconnectDeduped
    && Object.values(result.viewports).every(Boolean)
    && result.chatOk
    && result.alertLabel
    && result.journalOpen
    && result.darkMode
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
