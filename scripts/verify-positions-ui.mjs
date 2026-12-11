import { chromium } from 'playwright';
const token = process.env.REAL_TOKEN ?? '';
const symbol = (process.env.POSITION_SYMBOL ?? 'ADAUSDT').toUpperCase();
const base = 'http://127.0.0.1:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { level: 1, name: 'Tá»•ng quan' }).waitFor({ timeout: 30_000 });
await page.locator('.rail__item[data-label="Vá»‹ tháº¿"]').click();
await page.getByRole('heading', { level: 1, name: 'Vá»‹ tháº¿' }).waitFor({ timeout: 15_000 });
await page.getByText(symbol).first().waitFor({ timeout: 15_000 });
const row = await page.locator('table tbody tr', { hasText: symbol }).first().innerText();
const subline = await page.locator('.subline').first().innerText();
// Reload must stay on Positions (routing fix) and keep showing the position.
await page.reload({ waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { level: 1, name: 'Vá»‹ tháº¿' }).waitFor({ timeout: 20_000 });
await page.locator('table tbody tr', { hasText: symbol }).first().waitFor({ timeout: 20_000 });
const afterReload = await page.locator('table tbody tr', { hasText: symbol }).count();
await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/positions-ada.png', fullPage: true });
console.log(JSON.stringify({ subline: subline.replace(/\s+/g, ' ').trim(), row: row.replace(/\s+/g, ' ').trim(), stillOnPositionsAfterReload: afterReload > 0, pageErrors: errors }, null, 2));
await browser.close();
if (errors.length) process.exit(1);

