import { chromium } from 'playwright';

const base = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
let ok = false;
try {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByText('Market Copilot').first().waitFor({ timeout: 10_000 });
  const title = await page.title();
  await page.getByRole('button', { name: /Copilot/ }).click();
  const placeholder = await page.getByLabel('Tin nhắn').getAttribute('placeholder');
  ok = title.includes('Market Copilot') && Boolean(placeholder?.includes('/help'));
  console.log(JSON.stringify({ ok, title, placeholder }));
} finally {
  await browser.close();
}
if (!ok) process.exit(1);
