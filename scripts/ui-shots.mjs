import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8787';
const token = process.env.E2E_TOKEN ?? '';
const outDir = path.resolve('.taste-skill/shots');
await mkdir(outDir, { recursive: true });

const widths = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 390, height: 844 }
];

const pages = [
  { label: 'Tổng quan', heading: 'Tổng quan' },
  { label: 'Quét', heading: 'Quét thị trường' },
  { label: 'Vị thế', heading: 'Vị thế' },
  { label: 'Nhật ký', heading: 'Nhật ký & hiệu suất' },
  { label: 'Vận hành', heading: 'Vận hành' },
  { label: 'Cài đặt', heading: 'Cài đặt' },
  { label: 'Copilot', heading: 'Copilot' }
];

const report = { shots: [], overflow: [], errors: [] };
const browser = await chromium.launch({ channel: 'chrome', headless: true });

for (const viewport of widths) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (error) => report.errors.push(`${viewport.name}: ${String(error)}`));
  if (token) await page.addInitScript((value) => localStorage.setItem('copilot.controlToken', value), token);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Tổng quan' }).waitFor({ timeout: 15_000 });

  for (const item of pages) {
    await page.locator(`.rail__item[data-label="${item.label}"]`).click();
    await page.getByRole('heading', { name: item.heading }).first().waitFor({ timeout: 20_000 });
    if (item.label === 'Quét') await page.locator('.mobile-row:visible, .table:visible, .empty:visible').first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(300);
    const file = path.join(outDir, `${viewport.name}-${item.label.replace(/\s+/g, '-')}.png`);
    await page.screenshot({ path: file, fullPage: false });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    report.shots.push({ viewport: viewport.name, page: item.label, file: path.relative(process.cwd(), file), overflow });
    if (overflow > 1) report.overflow.push({ viewport: viewport.name, page: item.label, overflow });
  }

  if (viewport.name === 'desktop') {
    await page.locator('.rail__item[data-label^="Chuyển sang nền tối"]').click();
    await page.waitForTimeout(200);
    for (const label of ['Tổng quan', 'Quét']) {
      await page.locator(`.rail__item[data-label="${label}"]`).click();
      await page.getByRole('heading', { name: label === 'Quét' ? 'Quét thị trường' : 'Tổng quan' }).first().waitFor();
      if (label === 'Quét') await page.locator('.mobile-row:visible, .table:visible, .empty:visible').first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(300);
      const file = path.join(outDir, `dark-${label.replace(/\s+/g, '-')}.png`);
      await page.screenshot({ path: file, fullPage: false });
      report.shots.push({ viewport: 'dark', page: label, file: path.relative(process.cwd(), file), overflow: 0 });
    }
    await page.locator('.rail__item[data-label^="Chuyển sang nền sáng"]').click();
  }

  // Symbol detail from the first scan row.
  await page.locator('.rail__item[data-label="Quét"]').click();
  await page.getByRole('heading', { name: 'Quét thị trường' }).first().waitFor();
  const desktopRow = page.locator('.table tbody tr.is-clickable').first();
  const mobileRow = page.locator('.mobile-row').first();
  const row = (await desktopRow.isVisible().catch(() => false)) ? desktopRow : mobileRow;
  if (await row.count()) {
    await row.click();
    await page.locator('.page-head h1').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(700);
    const file = path.join(outDir, `${viewport.name}-Symbol.png`);
    await page.screenshot({ path: file, fullPage: false });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    report.shots.push({ viewport: viewport.name, page: 'Symbol', file: path.relative(process.cwd(), file), overflow });
    if (overflow > 1) report.overflow.push({ viewport: viewport.name, page: 'Symbol', overflow });
  }

  await page.close();
}

await browser.close();
console.log(JSON.stringify(report));
process.exit(report.overflow.length === 0 && report.errors.length === 0 ? 0 : 1);
