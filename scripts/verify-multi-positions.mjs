import { chromium } from 'playwright';
const token = process.env.REAL_TOKEN ?? '';
const symbols = (process.env.POSITION_SYMBOLS ?? 'ADAUSDT,XRPUSDT,DOGEUSDT').split(',').map((s) => s.trim().toUpperCase());
const base = 'http://127.0.0.1:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
await page.locator('.rail__item[data-label="Vị thế"]').click();
await page.getByRole('heading', { level: 1, name: 'Vị thế' }).waitFor({ timeout: 15_000 });
const rows = {};
for (const symbol of symbols) {
  await page.locator('table tbody tr', { hasText: symbol }).first().waitFor({ timeout: 20_000 });
  rows[symbol] = (await page.locator('table tbody tr', { hasText: symbol }).first().innerText()).replace(/\s+/g, ' ').trim();
}
await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/positions-3.png', fullPage: true });
const subline = (await page.locator('.subline').first().innerText()).replace(/\s+/g, ' ').trim();
console.log(JSON.stringify({ subline, rows, pageErrors: errors }, null, 2));
await browser.close();
if (errors.length) process.exit(1);
