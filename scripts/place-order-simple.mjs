import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
const symbol = (process.env.ORDER_SYMBOL ?? 'SOLUSDT').toUpperCase();
const hours = process.env.ORDER_HOURS ?? '8';
const side = (process.env.ORDER_SIDE ?? 'short').toLowerCase();
const base = 'http://127.0.0.1:8787';
if (!token) { console.log('missing REAL_TOKEN'); process.exit(2); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const confirmResponses = [];
page.on('response', (response) => {
  if (!response.url().includes('/api/chat/confirm')) return;
  void response.text().then((body) => confirmResponses.push({ status: response.status(), body })).catch(() => null);
});
const out = { symbol, hours, side, steps: [] };
const step = (name, detail = {}) => { out.steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };

try {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  const baseline = await page.evaluate(async (tokenValue) => {
    const status = await (await fetch('/api/status', { headers: { 'x-control-token': tokenValue } })).json();
    return (status.data?.positions ?? []).map((row) => row.symbol);
  }, token);
  step('baseline', { positions: baseline });

  await page.locator('.rail__item[data-label="Copilot"]').click();
  await page.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });
  await page.getByRole('tab', { name: /EXECUTE/ }).click();
  step('mode', { execute: true });

  await page.getByLabel('Tin nhắn').fill(`vào lệnh ${symbol} ${hours}h ${side}`);
  await page.getByRole('button', { name: 'Gửi' }).click();
  step('sent', { message: `vào lệnh ${symbol} ${hours}h ${side}` });

  const confirm = page.getByRole('button', { name: 'Xác nhận', exact: true });
  await confirm.waitFor({ timeout: 360_000 });
  const card = page.locator('.notice').last();
  const cardText = await card.innerText();
  const match = cardText.match(/Xác nhận\s+\w+\s+·\s+([A-Z0-9]+)/);
  const draftSymbol = match?.[1] ?? symbol;
  step('draft', { draftSymbol, preview: cardText.split('\n').filter((line) => line.trim()) });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/order-draft.png', fullPage: true });

  await confirm.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const buttons = [...document.querySelectorAll('button')];
    const target = buttons.find((button) => button.textContent?.trim() === 'Xác nhận');
    return Boolean(target) && !target.disabled;
  }, undefined, { timeout: 120_000 });
  await confirm.click();
  step('confirmed', { clicked: true, draftSymbol });
  await page.waitForTimeout(40_000);
  const text = await page.locator('.chat__messages').innerText();
  const tail = text.split('\n').filter((line) => line.trim()).slice(-18);
  step('result', { tail, confirmResponses });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/order-confirmed.png', fullPage: true });

  const state = await page.evaluate(async (tokenValue) => {
    const get = async (path) => (await fetch(path, { headers: { 'x-control-token': tokenValue } })).json();
    const [status, risk] = await Promise.all([get('/api/status'), get('/api/risk')]);
    return {
      positions: (status.data?.positions ?? []).map((row) => ({ symbol: row.symbol, amt: row.positionAmt, entry: row.entryPrice })),
      algos: (status.data?.algos ?? []).map((row) => ({ symbol: row.symbol, id: row.clientAlgoId, trigger: row.triggerPrice })),
      plans: (status.data?.plans ?? []).filter((plan) => plan.status === 'ENTERED_LIVE').map((plan) => plan.id + ':' + plan.plan.symbol),
      usedRisk: risk.data?.usedRiskPct
    };
  }, token);
  step('state', state);
  const opened = state.positions.find((row) => row.symbol === draftSymbol);
  out.draftSymbol = draftSymbol;
  out.ok = Boolean(opened) && state.algos.filter((row) => row.symbol === draftSymbol).length >= 2 && errors.length === 0;
} catch (error) {
  out.fatal = String(error);
  out.ok = false;
} finally {
  console.log(JSON.stringify({ ok: out.ok, fatal: out.fatal, pageErrors: errors, steps: out.steps }, null, 2));
  await browser.close();
}
if (!out.ok) process.exit(1);
