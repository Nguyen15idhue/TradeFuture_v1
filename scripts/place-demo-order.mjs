/**
 * One real-user demo order flow via the UI: ask the assistant, request a plan,
 * enter it through the two-step confirm card, then verify positions/algos.
 *
 * Required env: REAL_TOKEN (control token), ORDER_SYMBOL, ORDER_SIDE, ORDER_HOURS.
 * Optional: ORDER_QUERY (ASK question).
 */
import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
const symbol = process.env.ORDER_SYMBOL ?? '';
const side = process.env.ORDER_SIDE ?? 'short';
const hours = process.env.ORDER_HOURS ?? '8';
const askQuestion = process.env.ORDER_QUERY ?? `${symbol} có đủ tốt để vào lệnh giữ ${hours}h không?`;
const base = 'http://127.0.0.1:8787';
if (!token || !symbol) { console.log(JSON.stringify({ error: 'missing REAL_TOKEN/ORDER_SYMBOL' })); process.exit(2); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
const out = { symbol, side, hours, steps: [], pageErrors };
const step = (name, detail) => { out.steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };
const send = async (text) => {
  await page.getByLabel('Tin nhắn').fill(text);
  await page.getByRole('button', { name: 'Gửi' }).click();
  await page.waitForTimeout(1500);
  return (await page.locator('main').innerText()).split('\n').map((line) => line.trim()).filter(Boolean);
};
const chatPost = (mode, message) => page.evaluate(async ({ mode, message, token }) => {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-control-token': token },
    body: JSON.stringify({ mode, message })
  });
  return { status: response.status, body: await response.json() };
}, { mode, message, token });

try {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  step('boot', { authBanner: await page.locator('.auth-banner').count(), urlClean: !page.url().includes('token=') });

  await page.locator('.rail__item[data-label="Copilot"]').click();
  await page.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });

  await page.getByRole('tab', { name: /ASK/ }).click();
  const askLines = await send(askQuestion);
  step('ask-ai', { tail: askLines.slice(-5) });

  const newsLines = await send('Tin gì đang tác động BTC?');
  step('ask-news', { tail: newsLines.slice(-4) });

  // Request a fresh plan through the chat UI (this creates a plan, not an order).
  await page.getByRole('tab', { name: /EXECUTE/ }).click();
  let planReply = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const lines = await send(`/plan ${symbol} ${hours} ${side}`);
    const relevant = lines.filter((line) => line.includes('planId') || line.includes('NO_TRADE') || line.includes('AI ')).slice(-2);
    step('plan-request', { attempt, relevant });
    const result = await chatPost('execute', `/plan ${symbol} ${hours} ${side}`);
    if (result.body?.data?.planId) { planReply = result.body; break; }
    await page.waitForTimeout(1500);
  }
  if (!planReply) throw new Error('no approved plan after 4 attempts');
  const planId = planReply.body?.data?.planId ?? planReply.data?.planId;
  step('plan-approved', { planId, tier: planReply.body?.data?.tier ?? planReply.data?.tier, reply: (planReply.body?.reply ?? planReply.reply ?? '').slice(0, 200) });

  // Two-step enter: draft first, then the human presses Xác nhận.
  await send(`/enter ${planId}`);
  const confirm = page.getByRole('button', { name: 'Xác nhận' });
  await confirm.waitFor({ timeout: 15_000 });
  step('draft-created', { confirmButtons: await confirm.count() });
  await confirm.click();
  await page.waitForTimeout(3000);
  const after = (await page.locator('main').innerText()).split('\n').map((line) => line.trim()).filter(Boolean);
  step('order-confirmed', { tail: after.slice(-6) });

  const state = await page.evaluate(async (token) => {
    const get = async (path) => (await fetch(path, { headers: { 'x-control-token': token } })).json();
    const [status, risk, journal] = await Promise.all([get('/api/status'), get('/api/risk'), get('/api/journal?limit=10')]);
    return {
      positions: status.data?.positions?.map((row) => ({ symbol: row.symbol, amt: row.positionAmt, entry: row.entryPrice })) ?? [],
      algos: status.data?.algos?.map((row) => ({ symbol: row.symbol, id: row.clientAlgoId, trigger: row.triggerPrice })) ?? [],
      plans: status.data?.plans?.map((row) => ({ id: row.id, status: row.status })) ?? [],
      usedRisk: risk.data?.usedRiskPct,
      journalKinds: (journal.entries ?? []).map((row) => row.kind).slice(0, 8)
    };
  }, token);
  step('verify-state', state);
  out.ok = state.positions.some((row) => row.symbol === symbol) && state.algos.length >= 2 && pageErrors.length === 0;
} catch (error) {
  out.fatal = String(error);
  out.ok = false;
} finally {
  console.log(JSON.stringify({ ok: out.ok, fatal: out.fatal, steps: out.steps.length, pageErrors }, null, 2));
  await browser.close();
}
if (!out.ok) process.exit(1);
