import type { BinanceLimiter } from './binanceLimiter.js';

export interface FetchJsonOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST' | 'DELETE' | 'PUT';
  body?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  breaker?: CircuitBreaker;
  /** Weight-aware limiter: records 418 bans and pauses on 429. */
  limiter?: BinanceLimiter;
}

export class BinanceApiError extends Error {
  constructor(
    message: string,
    public readonly code: number,
    public readonly httpStatus: number,
    public readonly retriable: boolean
  ) {
    super(message);
    this.name = 'BinanceApiError';
  }
}

const FRIENDLY: Record<number, string> = {
  [-4120]: 'STOP/TP phải dùng /fapi/v1/algoOrder + triggerPrice, không dùng /fapi/v1/order',
  [-1102]: 'Thiếu tham số bắt buộc (thường là triggerPrice)',
  [-1021]: 'Lệch timestamp với server Binance',
  [-2019]: 'Margin không đủ',
  [-4164]: 'Notional dưới mức tối thiểu của symbol',
  [-1121]: 'Symbol không hợp lệ'
};

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Binance 418 bodies contain "banned until <epoch ms>". */
const bannedUntil = (message: string): number => {
  const match = message.match(/banned until\s+(\d{10,})/i);
  return match ? Number(match[1]) : 0;
};

function parseBody(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

/** Fetch JSON with timeout, retry/backoff for 429/418/5xx/network, and Binance error mapping. */
export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  const {
    timeoutMs = 15_000,
    retries = 3,
    baseDelayMs = 500,
    headers = {},
    method = 'GET',
    body,
    fetchImpl = fetch,
    sleep = defaultSleep,
    breaker,
    limiter
  } = options;

  if (breaker && !breaker.canPass()) {
    throw new BinanceApiError('circuit breaker đang mở', -1008, 0, false);
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method,
        headers: { accept: 'application/json', ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (response.status === 418) {
        // IP ban (418): retrying only extends the ban and hangs the caller for
        // minutes. Fail fast with Binance's own message (it contains the
        // "banned until" timestamp) so the UI can show it.
        const text = await response.text().catch(() => '');
        const parsed = parseBody(text) as { code?: number; msg?: string } | null;
        const message = parsed && typeof parsed === 'object' && parsed.msg
          ? parsed.msg
          : 'IP bị Binance tạm chặn (418)';
        limiter?.recordBan(bannedUntil(message));
        throw new BinanceApiError(message, Number(parsed?.code ?? -1003), 418, false);
      }

      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after'));
        // Cap the wait: an unbounded Retry-After can stall a scan for minutes.
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30_000)
          : baseDelayMs * 2 ** attempt;
        limiter?.pause(wait);
        lastError = new BinanceApiError(`rate limit 429`, -1003, 429, true);
        if (attempt < retries) { await sleep(wait); continue; }
        throw lastError;
      }

      if (response.status >= 500) {
        lastError = new BinanceApiError(`server ${response.status}`, -1000, response.status, true);
        if (attempt < retries) { await sleep(baseDelayMs * 2 ** attempt); continue; }
        throw lastError;
      }

      const text = await response.text();
      const parsed = parseBody(text);

      if (!response.ok) {
        const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { code?: number; msg?: string };
        const code = Number(obj.code ?? -1);
        const message = FRIENDLY[code] ?? obj.msg ?? `HTTP ${response.status}`;
        throw new BinanceApiError(message, code, response.status, false);
      }

      breaker?.recordSuccess();
      return parsed as T;
    } catch (error) {
      lastError = error;
      const retriable = error instanceof BinanceApiError ? error.retriable : true;
      if (attempt < retries && retriable) {
        await sleep(baseDelayMs * 2 ** attempt);
        continue;
      }
      // Only exhausted transient failures trip the breaker; permanent request
      // errors (e.g. -1102) must not block unrelated endpoints.
      if (retriable) breaker?.recordFailure();
      throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('fetchJson failed');
}

/** Small circuit breaker to stop hammering a failing endpoint. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(private readonly threshold = 5, private readonly cooldownMs = 30_000) {}

  canPass(now = Date.now()): boolean {
    return this.openedAt === 0 || now - this.openedAt >= this.cooldownMs;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = 0;
  }

  recordFailure(now = Date.now()): void {
    this.failures += 1;
    if (this.failures >= this.threshold) this.openedAt = now;
  }
}
