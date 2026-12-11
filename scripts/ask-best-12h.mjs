import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
const question = process.env.ASK_QUESTION ?? 'quét toàn bộ symbol, chọn 1 lệnh tốt nhất, giữ 12 tiếng';
const base = 'http://127.0.0.1:8787';
if (!token) { console.log('missing REAL_TOKEN'); process.exit(2); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));

try {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  await page.locator('.rail__item[data-label="Copilot"]').click();
  await page.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });
  await page.getByRole('tab', { name: /ASK/ }).click();

  const before = await page.locator('.msg--assistant').count();
  await page.getByLabel('Tin nhắn').fill(question);
  await page.getByRole('button', { name: 'Gửi' }).click();
  await page.waitForFunction(
    (count) => {
      const nodes = document.querySelectorAll('.msg--assistant');
      if (nodes.length <= count) return false;
      const last = nodes[nodes.length - 1];
      const labels = [...last.querySelectorAll('.chat-step__label')].map((node) => node.textContent ?? '');
      return labels.some((label) => label.startsWith('Xong'))
        && !last.querySelector('.chat-step__pulse');
    },
    before,
    { timeout: 420_000 }
  );

  const last = page.locator('.msg--assistant').last();
  const text = await last.innerText();
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/ask-12h.png', fullPage: true });
  console.log('--- ANSWER ---');
  console.log(text);
  console.log('--- END ---');
  console.log(JSON.stringify({ ok: errors.length === 0, pageErrors: errors }, null, 2));
} catch (error) {
  console.log('FATAL', String(error));
  console.log(JSON.stringify({ ok: false, pageErrors: errors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
