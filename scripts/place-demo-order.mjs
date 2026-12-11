/**
 * Real-user demo order: open the app, ask the assistant, request a plan for a
 * symbol the engine approved, confirm the two-step card, then verify exchange
 * state. No direct API shortcut for the order itself.
 *
 * Env: REAL_TOKEN, ORDER_SYMBOL, ORDER_SIDE, ORDER_HOURS
 */
import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
const symbol = process.env.ORDER_SYMBOL ?? '';
const side = process.env.ORDER_SIDE ?? 'short';
const hours = process.env.ORDER_HOURS ?? '8';
const base = 'http://127.0.0.1:8787';
if (!token || !symbol) { console.log(JSON.stringify({ error: 'missing REAL_TOKEN/ORDER_SYMBOL' })); process.exit(2); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
const steps = [];
const step = (name, detail) => { steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };
const mainText = async () => (await page.locator('main').innerText()).split('\n').map((line) => line.trim()).filter(Boolean);
const chatText = async () => (await page.locator('.chat__messages').innerText());
const send = async (text) => {
  await page.getByLabel('Tin nhắn').fill(text);
  await page.getByRole('button', { name: 'Gửi' }).click();
};
/** AI calls take 30-90s: wait for the assistant bubble to settle, not a fixed sleep. */
const waitReply = async (pattern, timeout = 240_000) => {
  await page.waitForFunction((source) => {
    const root = document.querySelector('.chat__messages');
    if (!root) return false;
    if (root.textContent?.includes('Đang xử lý…')) return false;
    const last = [...root.querySelectorAll('.msg--assistant')].pop();
    return Boolean(last && new RegExp(source).test(last.textContent ?? ''));
  }, pattern.source, { timeout });
  return chatText();
};
const state = () => page.evaluate(async (token) => {
  const get = async (path) => (await fetch(path, { headers: { 'x-control-token': token } })).json();
  const [status, risk, journal, monitor] = await Promise.all([
    get('/api/status'), get('/api/risk'), get('/api/journal?limit=12'), get('/api/ops/monitor')
  ]);
  return {
    positions: (status.data?.positions ?? []).map((row) => ({ symbol: row.symbol, amt: row.positionAmt, entry: row.entryPrice, mark: row.markPrice })),
    algos: (status.data?.algos ?? []).map((row) => ({ symbol: row.symbol, clientAlgoId: row.clientAlgoId, type: row.orderType, trigger: row.triggerPrice })),
    plans: (status.data?.plans ?? []).map((row) => ({ id: row.id, status: row.status })),
    usedRisk: risk.data?.usedRiskPct,
    journalKinds: (journal.entries ?? []).map((row) => row.kind).slice(0, 10),
    monitor: monitor.monitor ?? null,
    killSwitch: monitor.killSwitch ?? null
  };
}, token);

let ok = false;
try {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  step('boot', { authBanner: await page.locator('.auth-banner').count(), urlClean: !page.url().includes('token=') });

  await page.locator('.rail__item[data-label="Copilot"]').click();
  await page.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });

  await page.getByRole('tab', { name: /ASK/ }).click();
  await send(`${symbol} có đủ tốt để vào lệnh giữ ${hours}h không?`);
  const askText = await waitReply(/tier|NO_TRADE|không đủ|đủ tốt/i);
  step('ask', { tail: askText.split('\n').slice(-5) });

  // Pick candidates from data the user can see (universe + scan), then confirm
  // each with the read-only planner before touching the order path.
  const candidates = await page.evaluate(async ({ token, preferred }) => {
    const get = async (path) => (await fetch(path, { headers: { 'x-control-token': token } })).json();
    const post = async (message) => (await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-control-token': token },
      body: JSON.stringify({ mode: 'ask', message })
    })).json();
    const [universe, scan, status] = await Promise.all([
      get('/api/universe?env=both&limit=1000'),
      get('/api/scan?hours=8&rows=300&limit=1000'),
      get('/api/status')
    ]);
    const data = new Set((universe.data?.entries ?? []).map((row) => row.symbol));
    const exec = new Set((universe.exec?.entries ?? []).map((row) => row.symbol));
    const open = new Set((status.data?.positions ?? []).map((row) => row.symbol));
    const rows = (scan.data?.rows ?? [])
      .filter((row) => row.pass >= 6 && data.has(row.symbol) && exec.has(row.symbol) && !open.has(row.symbol))
      .sort((a, b) => b.pass - a.pass)
      .slice(0, 8);
    const out = [];
    for (const row of rows) {
      for (const hours of [8, 12]) {
        const result = await post(`${row.symbol} ${hours}h`);
        const plan = result.data?.plan;
        if (!result.ok || !plan) continue;
        const soft = (result.data.softFails ?? []).length;
        out.push({
          symbol: row.symbol,
          side: plan.side === 1 ? 'long' : 'short',
          hours,
          tier: result.data.tier,
          soft,
          risk: plan.riskPct,
          preferred: row.symbol === preferred
        });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 2400));
    }
    out.sort((a, b) => a.soft - b.soft || Number(b.preferred) - Number(a.preferred) || b.risk - a.risk);
    return out.slice(0, 6);
  }, { token, preferred: symbol });
  step('candidates', { list: candidates.map((row) => `${row.symbol}:${row.side}:${row.hours}:${row.tier}:soft${row.soft}`) });
  if (!candidates.length) throw new Error('no valid plan candidate right now');

  // Prefer the requested symbol when it still qualifies, otherwise take the best.
  const ordered = [
    ...candidates.filter((row) => row.symbol === symbol),
    ...candidates.filter((row) => row.symbol !== symbol)
  ];

  await page.getByRole('tab', { name: /EXECUTE/ }).click();
  let planId = null;
  let chosen = null;
  for (const candidate of ordered) {
    await send(`/plan ${candidate.symbol} ${candidate.hours} ${candidate.side}`);
    const text = await waitReply(/pln_[a-z0-9]{6,}|NO_TRADE|AI_NOT_APPROVED|mã:/i);
    const id = (text.match(/pln_[a-z0-9]{6,}/) ?? [])[0] ?? null;
    step('plan', { symbol: candidate.symbol, hours: candidate.hours, side: candidate.side, planId: id, tail: text.split('\n').slice(-4) });
    if (id) { planId = id; chosen = candidate; break; }
  }
  if (!planId) throw new Error('no approved planId in UI');

  const before = await state();
  step('state-before', { positions: before.positions.length, algos: before.algos.length });

  await send(`/enter ${planId}`);
  const confirm = page.getByRole('button', { name: 'Xác nhận' });
  await confirm.waitFor({ timeout: 60_000 });
  step('draft', { confirmButtons: await confirm.count(), preview: (await chatText()).split('\n').filter((line) => line.includes(symbol)).slice(-3) });
  await confirm.click();
  await page.waitForFunction(() => {
    const root = document.querySelector('.chat__messages');
    return root ? !root.textContent?.includes('Đang xử lý…') && /LIVE_ENTERED|LIVE|notional|qty|FAILED|PLAN_NOT_FOUND|PLAN_EXPIRED/i.test(root.textContent ?? '') : false;
  }, undefined, { timeout: 90_000 });
  step('confirmed', { tail: (await chatText()).split('\n').slice(-8) });

  const after = await state();
  step('state-after', after);
  const target = chosen?.symbol ?? symbol;
  ok = after.positions.some((row) => row.symbol === target)
    && after.algos.filter((row) => row.symbol === target).length >= 2
    && pageErrors.length === 0;
} catch (error) {
  steps.push({ name: 'fatal', error: String(error) });
  console.log(`FATAL ${String(error)}`);
} finally {
  console.log(JSON.stringify({ ok, pageErrors, steps }, null, 2));
  await browser.close();
}
if (!ok) process.exit(1);
