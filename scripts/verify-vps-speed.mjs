import { chromium } from 'playwright';

const base = process.env.BASE_URL ?? 'http://43.240.117.54:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const session = process.env.SESSION;
if (session) {
  await context.addCookies([{
    name: 'copilot_session',
    value: session,
    domain: new URL(base).hostname,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax'
  }]);
}
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const out = { steps: [] };
const step = (name, detail = {}) => { out.steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };

try {
  const started = Date.now();
  await page.goto(`${base}/positions`, { waitUntil: 'domcontentloaded' });
  await page.locator('text=1. Vị thế đang mở').waitFor({ timeout: 30_000 });
  await page.locator('table tbody tr').first().waitFor({ timeout: 30_000 });
  step('positions-load', { ms: Date.now() - started, rows: await page.locator('table tbody tr').count() });

  const historyStart = Date.now();
  await page.getByRole('tab', { name: /Lịch sử vị thế/ }).click();
  await page.locator('text=3. Lịch sử vị thế').waitFor({ timeout: 15_000 });
  step('history-tab', { ms: Date.now() - historyStart, rows: await page.locator('table tbody tr').count() });

  const fillsStart = Date.now();
  await page.getByRole('tab', { name: /Lịch sử giao dịch/ }).click();
  await page.locator('text=4. Lịch sử giao dịch').waitFor({ timeout: 15_000 });
  step('fills-tab', { ms: Date.now() - fillsStart, rows: await page.locator('table tbody tr').count() });

  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/vps-positions-speed.png', fullPage: true });
  console.log(JSON.stringify({ ok: errors.length === 0, pageErrors: errors, steps: out.steps }, null, 2));
} catch (error) {
  console.log('FATAL', String(error));
  console.log(JSON.stringify({ ok: false, pageErrors: errors, steps: out.steps }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
