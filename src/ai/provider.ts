import { config } from '../config.js';

export class AiError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'AiError';
  }
}

export interface AiRequest {
  system: string;
  user: string;
  model: string;
  timeoutMs: number;
}

export interface AiResponse {
  text: string;
  model: string;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
}

export interface AiProvider {
  name: string;
  complete(request: AiRequest): Promise<AiResponse>;
}

export class UnavailableProvider implements AiProvider {
  readonly name = 'unavailable';

  constructor(private readonly reason = 'AI chưa được cấu hình') {}

  async complete(): Promise<AiResponse> {
    throw new AiError('AI_UNAVAILABLE', this.reason);
  }
}

export interface HttpProviderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
  name?: string;
}

/** Base URL + key actually configured, without ever exposing the key in a response. */
export interface AiEndpoint {
  baseUrl: string;
  apiKey: string;
  host: string;
}

export function aiEndpoint(): AiEndpoint | null {
  const baseUrl = process.env.AI_BASE_URL?.trim();
  const apiKey = process.env.AI_API_KEY?.trim();
  if (!baseUrl || !apiKey) return null;
  const root = baseUrl.replace(/\/+$/, '');
  let host = root;
  try { host = new URL(root).host; } catch { /* keep the raw string */ }
  return { baseUrl: root, apiKey, host };
}

/**
 * Node fetch reports connection failures as a bare "fetch failed"; the useful
 * part (ENOTFOUND / ECONNREFUSED / ETIMEDOUT / self-signed cert) is in `cause`.
 * Keep it in the error so the UI says "bridge down" instead of nothing.
 */
export function describeFetchError(error: unknown, host?: string): string {
  const cause = (error as { cause?: { code?: string; errno?: string | number; message?: string } } | null)?.cause;
  const code = cause?.code ?? (cause?.errno !== undefined ? String(cause.errno) : undefined);
  const detail = code ?? cause?.message ?? (error instanceof Error ? error.message : 'unknown');
  return host ? `${host}: ${detail}` : String(detail);
}

/** Connection errors worth a second attempt; a refused port or bad host is not. */
const TRANSIENT_CODES = new Set(['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

const causeCode = (error: unknown): string | undefined => {
  const cause = (error as { cause?: { code?: string; errno?: string | number } } | null)?.cause;
  if (cause?.code) return cause.code;
  return cause?.errno !== undefined ? String(cause.errno) : undefined;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** OpenAI-compatible chat-completions provider. */
export function createHttpProvider(options: HttpProviderOptions): AiProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const root = options.baseUrl.replace(/\/+$/, '');
  let host = root;
  try { host = new URL(root).host; } catch { /* keep the raw string */ }
  return {
    name: options.name ?? 'http',
    async complete(request: AiRequest): Promise<AiResponse> {
      const started = Date.now();
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        let response: Response;
        try {
          response = await fetchImpl(`${root}/chat/completions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${options.apiKey}`
            },
            body: JSON.stringify({
              model: request.model,
              temperature: 0.1,
              max_tokens: config.ai.maxTokens,
              messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: request.user }
              ]
            }),
            signal: AbortSignal.timeout(request.timeoutMs)
          });
        } catch (error) {
          lastError = error;
          // VPS DNS occasionally returns EAI_AGAIN; one short retry saves the turn.
          const transient = attempt < 2 && TRANSIENT_CODES.has(causeCode(error) ?? '');
          if (!transient) {
            throw new AiError('AI_UNREACHABLE', `không kết nối được AI tại ${describeFetchError(lastError, host)}`);
          }
          await sleep(400);
          continue;
        }

        const text = await response.text();
        if (!response.ok) {
          throw new AiError('AI_HTTP', `HTTP ${response.status}: ${text.slice(0, 200)}`);
        }
        let parsed: {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new AiError('AI_BAD_RESPONSE', 'response không phải JSON');
        }
        const content = parsed.choices?.[0]?.message?.content;
        if (typeof content === 'string' && content.trim()) {
          return {
            text: content,
            model: request.model,
            latencyMs: Date.now() - started,
            tokensIn: Number(parsed.usage?.prompt_tokens ?? 0),
            tokensOut: Number(parsed.usage?.completion_tokens ?? 0)
          };
        }
        // OpenRouter sometimes returns an empty completion; retry once so the
        // analyst/critic fail-safe does not turn a hiccup into a VETO.
        lastError = new AiError('AI_EMPTY', 'model trả nội dung rỗng');
        if (attempt < 2) await sleep(400);
      }
      throw lastError instanceof Error ? lastError : new AiError('AI_EMPTY', 'model trả nội dung rỗng');
    }
  };
}

export type AiRole = 'analyst' | 'critic';

export function providerFromEnv(role: AiRole): AiProvider {
  const endpoint = aiEndpoint();
  if (!endpoint) return new UnavailableProvider(`thiếu AI_BASE_URL/AI_API_KEY cho ${role}`);
  const model = role === 'analyst'
    ? (process.env.AI_MODEL_ANALYST?.trim() || config.ai.briefModel)
    : (process.env.AI_MODEL_CRITIC?.trim() || config.ai.fastModel);
  return createHttpProvider({ baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, model, name: `http-${role}` });
}

export function modelFor(role: AiRole): string {
  return role === 'analyst'
    ? (process.env.AI_MODEL_ANALYST?.trim() || config.ai.briefModel)
    : (process.env.AI_MODEL_CRITIC?.trim() || config.ai.fastModel);
}
