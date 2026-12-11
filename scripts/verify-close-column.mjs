import { chromium } from 'playwright';

const base = process.env.BASE_URL ?? 'http://43.240.117.54:8787';
const session = process.env.SESSION;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
if (session) {
  await context.addCookies([{ name: 'copilot_session', value: session, domain: new URL(base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
}
const page = await context.newPage();
await page.goto(`${base}/positions`, { waitUntil: 'domcontentloaded' });
await page.locator('text=1. Vị thế đang mở').waitFor({ timeout: 30_000 });
await page.locator('table tbody tr').first().waitFor({ timeout: 30_000 });
const text = await page.locator('main').innerText();
console.log(JSON.stringify({
  hasColumn: text.includes('Đóng dự kiến'),
  rows: await page.locator('table tbody tr').count(),
  positionTable: (await page.locator('table').first().innerText()).split('\n').slice(0, 8)
}, null, 2));
await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/vps-positions-close-column.png', fullPage: true });
await browser.close();
