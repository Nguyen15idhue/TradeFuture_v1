import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
if (!token) { console.log('missing REAL_TOKEN'); process.exit(2); }
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const out = { steps: [] };
const step = (name, detail = {}) => { out.steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };

try {
  await page.goto(`http://127.0.0.1:8787/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });

  await page.locator('.rail__item[data-label="Vị thế"]').click();
  await page.getByRole('heading', { level: 1, name: 'Vị thế' }).waitFor({ timeout: 15_000 });
  await page.locator('text=1. Vị thế đang mở').waitFor({ timeout: 15_000 });
  await page.locator('table tbody tr').first().waitFor({ timeout: 20_000 }).catch(() => null);
  await page.waitForTimeout(500);
  const tabNames = await page.getByRole('tab').allInnerTexts();
  step('positions', {
    tabs: tabNames,
    rows: await page.locator('table tbody tr').count()
  });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/page-positions.png', fullPage: true });

  await page.getByRole('tab', { name: /Chờ khớp/ }).click();
  await page.locator('text=2. Giao dịch đang chờ khớp lệnh').waitFor({ timeout: 10_000 });
  step('positions-pending', { visible: true });

  await page.getByRole('tab', { name: /Lịch sử vị thế/ }).click();
  await page.locator('text=3. Lịch sử vị thế').waitFor({ timeout: 10_000 });
  step('positions-history', { rows: await page.locator('table tbody tr').count() });

  await page.getByRole('tab', { name: /Lịch sử giao dịch/ }).click();
  await page.locator('text=4. Lịch sử giao dịch').waitFor({ timeout: 10_000 });
  const beforePager = await page.locator('main').innerText();
  const pagerBefore = /1–10 \/ \d+/.test(beforePager);
  await page.getByRole('button', { name: 'Sau' }).click();
  await page.waitForTimeout(300);
  const afterPager = await page.locator('main').innerText();
  await page.locator('select').first().selectOption('20');
  await page.waitForTimeout(300);
  const afterSize = await page.locator('select').first().inputValue();
  step('positions-fills', {
    rows: await page.locator('table tbody tr').count(),
    pagerBefore,
    pagerAfter: /11–\d+ \/ \d+/.test(afterPager),
    pageSize: afterSize
  });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/page-positions-fills.png', fullPage: true });

  await page.locator('.rail__item[data-label="Báo cáo"]').click();
  await page.getByRole('heading', { level: 1, name: 'Báo cáo hiệu suất' }).waitFor({ timeout: 15_000 });
  const reportText = await page.locator('main').innerText();
  step('reports', {
    netPnl: reportText.includes('Net PnL'),
    sharpe: reportText.includes('Sharpe'),
    mdd: reportText.includes('Max drawdown'),
    svg: await page.locator('main svg').count(),
    rows: await page.locator('table tbody tr').count()
  });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/page-reports.png', fullPage: true });

  await page.locator('.rail__item[data-label="Log hệ thống"]').click();
  await page.getByRole('heading', { level: 1, name: 'Log hệ thống' }).waitFor({ timeout: 15_000 });
  step('logs', { rows: await page.locator('table tbody tr').count() });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/page-logs.png', fullPage: true });

  await page.goto(`http://127.0.0.1:8787/journal?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 15_000 });
  step('journal-removed', { fallback: true, url: page.url() });

  console.log(JSON.stringify({ ok: errors.length === 0, pageErrors: errors, steps: out.steps }, null, 2));
} catch (error) {
  console.log('FATAL', String(error));
  console.log(JSON.stringify({ ok: false, pageErrors: errors, steps: out.steps }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
