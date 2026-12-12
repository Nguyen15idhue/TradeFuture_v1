/**
 * OpenAI-compatible AI shim for Market Copilot.
 *
 * The app only speaks OpenAI chat-completions (`AI_BASE_URL`). This process
 * turns that into `opencode run` with the app's real system prompt, so a
 * machine with an authenticated `opencode` CLI can act as the model backend.
 *
 *   node scripts/ai-shim.mjs
 *   SHIM_HOST=0.0.0.0 SHIM_PORT=8791 node scripts/ai-shim.mjs
 *
 * Docker on Linux: the app reaches the host as host.docker.internal, so the
 * shim must bind an address the container can see (0.0.0.0 + firewall, or the
 * docker bridge IP). Keep 127.0.0.1 when the app runs on the same host.
 *
 * Requires: `opencode` in PATH with auth configured (`opencode auth login`).
 * Endpoints: GET /health, GET /v1/models, POST /v1/chat/completions.
 * This is a test/dev bridge, not a production model proxy.
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

const PORT = Number(process.env.SHIM_PORT ?? 8791);
const HOST = process.env.SHIM_HOST ?? '127.0.0.1';
const DEFAULT_MODEL = process.env.SHIM_DEFAULT_MODEL ?? 'opencode-go/hy4-flash';
const TIMEOUT_MS = Number(process.env.SHIM_TIMEOUT_MS ?? 150_000);
const TOKEN = process.env.SHIM_TOKEN?.trim() || '';
const isWin = process.platform === 'win32';
const BIN = process.env.OPENCODE_BIN?.trim() || (isWin ? 'opencode.cmd' : 'opencode');

let seq = 0;

const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', (chunk) => {
    data += chunk;
    if (data.length > 2_000_000) reject(new Error('request too large'));
  });
  req.on('end', () => {
    try { resolve(JSON.parse(data || '{}')); } catch (error) { reject(error); }
  });
});

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function complete(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const user = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n');
  const model = String(body.model || DEFAULT_MODEL);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'mc-ai-'));
  const config = {
    $schema: 'https://opencode.ai/config.json',
    agent: {
      mc: {
        model,
        // The system prompt stays a real system instruction; fact-pack data
        // stays inside the attached user file.
        prompt: `Bạn đang chạy như backend LLM cho một ứng dụng. Bạn KHÔNG có tool runtime; các tool trong prompt là API của ứng dụng, hãy trả JSON tool call để ứng dụng thực thi.\n\n${system}`,
        tools: {}
      }
    }
  };
  const configPath = path.join(dir, 'opencode.json');
  const userPath = path.join(dir, 'user.txt');
  await writeFile(configPath, JSON.stringify(config), 'utf8');
  await writeFile(userPath, user, 'utf8');

  try {
    return await new Promise((resolve, reject) => {
      const args = ['run', '--agent', 'mc', '--format', 'json', '--file', path.basename(userPath),
        'Xử lý nội dung trong file đính kèm theo SYSTEM. Chỉ trả JSON hợp lệ, KHÔNG dùng công cụ, không markdown.'];
      const child = spawn(BIN, args, { cwd: dir, windowsHide: true, shell: isWin, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`opencode timeout after ${TIMEOUT_MS}ms; stderr=${stderr.slice(0, 300)}`));
      }, TIMEOUT_MS);
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (code) => {
        clearTimeout(timer);
        let text = '';
        let tokensIn = 0;
        let tokensOut = 0;
        for (const line of stdout.split(/\r?\n/)) {
          try {
            const row = JSON.parse(line);
            if (row.type === 'text' && typeof row.part?.text === 'string') text = row.part.text;
            if (row.type === 'step_finish') {
              tokensIn += Number(row.part?.tokens?.input ?? 0);
              tokensOut += Number(row.part?.tokens?.output ?? 0);
            }
          } catch { /* ignore non-JSON lines */ }
        }
        if (!text.trim()) {
          return reject(new Error(`empty opencode output (exit ${code}); stderr=${stderr.slice(0, 300)}`));
        }
        resolve({ text, tokensIn, tokensOut });
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
      return json(res, 401, { error: { message: 'unauthorized' } });
    }
    if (req.url === '/health') return json(res, 200, { ok: true, model: DEFAULT_MODEL });
    if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
      return json(res, 200, {
        object: 'list',
        data: [{ id: DEFAULT_MODEL, object: 'model', owned_by: 'opencode' }]
      });
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404);
      return res.end();
    }
    const body = await readBody(req);
    const started = Date.now();
    const result = await complete(body);
    const model = String(body.model || DEFAULT_MODEL);
    console.log(`chat.completions ${model} ${Date.now() - started}ms in=${result.tokensIn} out=${result.tokensOut}`);
    return json(res, 200, {
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: result.text }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: result.tokensIn,
        completion_tokens: result.tokensOut,
        total_tokens: result.tokensIn + result.tokensOut
      }
    });
  } catch (error) {
    console.error('ai-shim error:', String(error));
    json(res, 500, { error: { message: String(error) } });
  }
});

await new Promise((resolve) => server.listen(PORT, HOST, resolve));
console.log(`ai-shim listening on ${HOST}:${PORT} (bin=${BIN}, model=${DEFAULT_MODEL})`);
