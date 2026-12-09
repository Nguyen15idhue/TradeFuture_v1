import { config } from '../config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET = /(api[-_]?key|secret|token|password|authorization)/i;

/** Recursively redact secret-looking keys before anything is logged. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[deep]';
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      // API keys/secrets/tokens are strings; numeric counters such as
      // tokensIn/tokensOut are metrics and must stay visible in logs.
      out[key] = SECRET.test(key) && typeof item === 'string'
        ? '****'
        : redact(item, depth + 1);
    }
    return out;
  }
  return value;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export function createLogger(level: LogLevel = 'info', bindings: Record<string, unknown> = {}): Logger {
  const min = ORDER[level] ?? ORDER.info;
  const write = (lvl: LogLevel, message: string, fields?: Record<string, unknown>): void => {
    if (ORDER[lvl] < min) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: lvl,
      msg: message,
      ...(redact({ ...bindings, ...fields }) as Record<string, unknown>)
    });
    process.stdout.write(`${line}\n`);
  };
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
    child: (extra) => createLogger(level, { ...bindings, ...extra })
  };
}

/** Mask token query values so request logs never leak CONTROL_TOKEN. */
export function maskUrl(url: string): string {
  return url.replace(/([?&](?:token|control_token|api_key|apikey)=)[^&]*/gi, '$1****');
}

export const logger = createLogger((config.logLevel as LogLevel) || 'info');
