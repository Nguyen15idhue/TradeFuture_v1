import { chromium } from 'playwright';

const base = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8787';
const token = process.env.E2E_TOKEN ?? '';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
let ok = false;
const result = { title: '', placeholder: '', journalHeading: '', journalCards: 0, journalTable: false };
try {
  if (token) {
    await page.addInitScript((value) => {
      localStorage.setItem('copilot.controlToken', value);
    }, token);
  }
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByText('Market Copilot').first().waitFor({ timeout: 10_000 });
  result.title = await page.title();

  await page.getByRole('button', { name: /Copilot/ }).click();
  result.placeholder = (await page.getByLabel('Tin nhắn').getAttribute('placeholder')) ?? '';

  await page.getByRole('button', { name: /Nhật ký/ }).click();
  const heading = page.getByRole('heading', { name: 'Nhật ký & hiệu suất' });
  await heading.waitFor({ timeout: 10_000 });
  result.journalHeading = (await heading.textContent())?.trim() ?? '';
  await page.getByRole('link', { name: 'CSV' }).waitFor({ timeout: 10_000 });
  result.journalCards = await page.locator('section.panel .card').count();
  result.journalTable = (await page.locator('section.panel table').count()) > 0;

  ok = result.title.includes('Market Copilot')
    && result.placeholder.includes('/help')
    && result.journalHeading.includes('Nhật ký')
    && (token ? result.journalCards >= 8 : true);
} finally {
  console.log(JSON.stringify({ ok, ...result }));
  await browser.close();
}
if (!ok) process.exit(1);
