const token = process.env.REAL_TOKEN ?? '';
const mode = process.env.CHAT_MODE ?? 'ask';
const message = process.env.CHAT_MESSAGE ?? '';
const sessionId = process.env.CHAT_SESSION ?? 'scan-12h-final';
if (!token || !message) { console.log('missing REAL_TOKEN/CHAT_MESSAGE'); process.exit(2); }

const started = Date.now();
const response = await fetch('http://127.0.0.1:8787/api/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-control-token': token },
  body: JSON.stringify({ mode, message, sessionId })
});
const body = await response.json();
console.log('HTTP', response.status, 'ms', Date.now() - started);
console.log('TOOLS', JSON.stringify(body.tools));
console.log('DRAFT', body.draftId ?? null, body.action ?? null);
console.log('PLAN', body.planId ?? null);
console.log('--- ANSWER ---');
console.log(body.answer ?? body.reply ?? '');
console.log('--- END ---');
if (body.preview) console.log('PREVIEW', JSON.stringify(body.preview));
