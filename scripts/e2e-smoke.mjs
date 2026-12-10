import { chromium } from 'playwright';

const base = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8787';
const token = process.env.E2E_TOKEN ?? '';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const result = { ok: false, title: '', pages: {}, navItems: 0, errors: [] };
page.on('pageerror', (error) => result.errors.push(String(error)));

async function visit(label, heading) {
  await page.locator(`.rail__item[data-label="${label}"]`).click();
  await page.getByRole('heading', { name: heading }).first().waitFor({ timeout: 15_000 });
  result.pages[label] = String(heading);
}

try {
  if (token) {
    await page.addInitScript((value) => localStorage.setItem('copilot.controlToken', value), token);
  }
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Tổng quan' }).waitFor({ timeout: 15_000 });
  result.title = await page.title();
  result.navItems = await page.locator('.rail__item').count();
  result.themeDefault = await page.evaluate(() => document.documentElement.dataset.theme);
  result.kpi = ((await page.locator('.kpi--lead .kpi__value').first().textContent()) ?? '').trim();
  result.overviewErrors = token ? await page.locator('.error-line').count() : 0;

  await page.getByRole('button', { name: 'Chuyển sang nền tối' }).click();
  result.themeDark = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole('button', { name: 'Chuyển sang nền sáng' }).click();
  result.themeBack = await page.evaluate(() => document.documentElement.dataset.theme);

  await visit('Quét', 'Quét thị trường');
  await page.locator('.table:visible, .empty:visible').first().waitFor({ timeout: 30_000 });
  if (token) result.scanRows = await page.locator('.table:visible tbody tr').count();

  await visit('Vị thế', 'Vị thế');
  await visit('Nhật ký', /Nhật ký/);
  await visit('Vận hành', 'Vận hành');
  await page.getByRole('button', { name: /Bật kill switch|Tắt kill switch/ }).waitFor({ timeout: 10_000 });

  await visit('Cài đặt', 'Cài đặt');
  await page.getByLabel('CONTROL_TOKEN').waitFor();

  await visit('Copilot', 'Copilot');
  result.placeholder = (await page.getByLabel('Tin nhắn').getAttribute('placeholder')) ?? '';
  result.chatModes = await page.getByRole('tab', { name: /ASK|EXECUTE/ }).count();
  await page.getByRole('tab', { name: /EXECUTE/ }).click();
  result.executePlaceholder = (await page.getByLabel('Tin nhắn').getAttribute('placeholder')) ?? '';

  if (token) {
    const anon = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await anon.goto(base, { waitUntil: 'domcontentloaded' });
    await anon.getByText(/CONTROL_TOKEN/).first().waitFor({ timeout: 15_000 });
    result.anonBanner = true;
    await anon.close();
  } else {
    result.anonBanner = true;
  }

  result.ok = result.title.includes('Market Copilot')
    && result.navItems === 8
    && result.themeDefault === 'light'
    && result.themeDark === 'dark'
    && result.themeBack === 'light'
    && result.anonBanner
    && result.overviewErrors === 0
    && (token ? result.kpi.includes('%') : true)
    && (token ? result.scanRows > 0 : true)
    && result.placeholder.includes('Hỏi')
    && result.chatModes === 2
    && result.executePlaceholder.includes('/plan')
    && result.errors.length === 0;
} catch (error) {
  result.errors.push(String(error));
} finally {
  console.log(JSON.stringify(result));
  await browser.close();
}
if (!result.ok) process.exit(1);
