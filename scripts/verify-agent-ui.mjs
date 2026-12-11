import { chromium } from 'playwright';

const token = process.env.REAL_TOKEN ?? '';
const base = 'http://127.0.0.1:8787';
if (!token) { console.log('missing REAL_TOKEN'); process.exit(2); }

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const out = {};

try {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1, name: 'Tổng quan' }).waitFor({ timeout: 30_000 });
  await page.locator('.rail__item[data-label="Copilot"]').click();
  await page.getByRole('heading', { level: 1, name: 'Copilot' }).waitFor({ timeout: 15_000 });

  out.tabs = await page.getByRole('tab').allTextContents();
  out.hasHistoryButton = await page.getByRole('button', { name: /Lịch sử phiên/ }).count();

  await page.getByLabel('Tin nhắn').fill('7 gate là gì?');
  await page.getByRole('button', { name: 'Gửi' }).click();

  // Timeline must appear while the agent works (reasoning/tool/answer).
  await page.locator('.chat-timeline').first().waitFor({ timeout: 180_000 });
  await page.locator('.chat-step').first().waitFor({ timeout: 10_000 });
  out.stepsWhileRunning = await page.locator('.chat-step').allTextContents();
  out.hasToolStep = await page.locator('.chat-step').filter({ hasText: /knowledge_search|tool|reasoning|Đang/ }).count() > 0;

  // Wait for the final answer and the done step.
  await page.getByText('Xong', { exact: false }).first().waitFor({ timeout: 180_000 });
  const messages = page.locator('.chat__messages .msg');
  out.messageCount = await messages.count();
  const last = messages.last();
  out.answerChars = (await last.innerText()).length;
  out.stepsFinal = await last.locator('.chat-step').allTextContents();

  // Sessions panel
  await page.getByRole('button', { name: /Lịch sử phiên/ }).click();
  await page.getByRole('heading', { name: 'Phiên chat đã lưu' }).waitFor({ timeout: 10_000 });
  out.sessionRows = await page.locator('.panel .btn--ghost').count();
  await page.screenshot({ path: 'C:/Users/ADMIN/AppData/Local/Temp/opencode/agent-timeline.png', fullPage: true });

  out.pageErrors = errors;
  out.ok = errors.length === 0
    && out.hasToolStep
    && out.answerChars > 200
    && out.tabs.length === 2
    && out.hasHistoryButton > 0
    && out.sessionRows > 0;
} catch (error) {
  out.fatal = String(error);
  out.pageErrors = errors;
  out.ok = false;
} finally {
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
}
if (!out.ok) process.exit(1);
