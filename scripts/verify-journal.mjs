import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
if (!token) { console.log('missing REAL_TOKEN'); process.exit(2); }
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
try {
  await page.goto(`http://127.0.0.1:8787/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  await page.locator('.rail__item[data-label="Nhật ký"]').click();
  await page.getByRole('heading', { level: 1, name: 'Nhật ký & hiệu suất' }).waitFor({ timeout: 15_000 });
  await page.locator('table tbody tr').first().waitFor({ timeout: 30_000 });
  const rows = await page.locator('table tbody tr').allInnerTexts();
  console.log('ROWS', rows.length);
  for (const row of rows.slice(0, 8)) console.log(row.replace(/\n/g, ' | '));
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/journal-history.png', fullPage: true });
  console.log(JSON.stringify({ ok: errors.length === 0, pageErrors: errors }, null, 2));
} catch (error) {
  console.log('FATAL', String(error));
  process.exitCode = 1;
} finally {
  await browser.close();
}
