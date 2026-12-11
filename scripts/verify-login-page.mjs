import { chromium } from 'playwright';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
await page.getByRole('heading', { name: 'Tạo tài khoản quản trị' }).waitFor({ timeout: 30_000 });
await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/vps-login.png', fullPage: true });
console.log(JSON.stringify({ ok: true, url: base }));
await browser.close();
