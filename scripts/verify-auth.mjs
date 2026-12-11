import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const out = { steps: [] };
const step = (name, detail = {}) => { out.steps.push({ name, ...detail }); console.log(`STEP ${name}: ${JSON.stringify(detail)}`); };

try {
  await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Tạo tài khoản quản trị' }).waitFor({ timeout: 30_000 });
  step('setup-page', { visible: true });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/login-setup.png', fullPage: true });

  await page.locator('input[autocomplete="username"]').fill('admin');
  const passwords = page.locator('input[type="password"]');
  await passwords.nth(0).fill('TestAuth-12345');
  await passwords.nth(1).fill('TestAuth-12345');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  step('setup-success', { dashboard: true });

  await page.locator('.rail__item[data-label="Đăng xuất"]').click();
  await page.getByRole('heading', { name: 'Đăng nhập' }).waitFor({ timeout: 15_000 });
  step('logout', { loginPage: true });

  await page.locator('input[autocomplete="username"]').fill('admin');
  await page.locator('input[type="password"]').fill('TestAuth-12345');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  step('login-success', { dashboard: true });
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/login-success.png', fullPage: true });

  console.log(JSON.stringify({ ok: errors.length === 0, pageErrors: errors, steps: out.steps }, null, 2));
} catch (error) {
  console.log('FATAL', String(error));
  console.log(JSON.stringify({ ok: false, pageErrors: errors, steps: out.steps }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
