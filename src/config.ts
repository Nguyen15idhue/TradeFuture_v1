import { existsSync } from 'node:fs';

// Local dev: load .env without adding a dependency. Docker injects env vars directly.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const text = (key: string, fallback = ''): string => {
  const value = process.env[key];
  return value && value.trim() ? value.trim() : fallback;
};

const integer = (key: string, fallback: number): number => {
  const value = Number(text(key, ''));
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
};

const decimal = (key: string, fallback: number): number => {
  const value = Number(text(key, ''));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const env = text('NODE_ENV', 'development');

export const config = {
  env,
  isProd: env === 'production',
  host: text('HOST', '127.0.0.1'),
  port: integer('PORT', 8787),
  controlToken: text('CONTROL_TOKEN'),
  logLevel: text('LOG_LEVEL', 'info'),
  dataFreshnessMs: integer('DATA_FRESHNESS_MS', 60_000),
  db: {
    host: text('DB_HOST', '127.0.0.1'),
    port: integer('DB_PORT', 3306),
    name: text('DB_NAME', 'copilot'),
    user: text('DB_USER', 'copilot'),
    password: text('DB_PASSWORD')
  },
  binance: {
    baseUrl: text('BINANCE_DEMO_BASE_URL', 'https://demo-fapi.binance.com'),
    apiKey: text('BINANCE_API_KEY'),
    apiSecret: text('BINANCE_API_SECRET')
  },
  ai: {
    opencodeBin: text('OPENCODE_BIN', 'opencode'),
    briefModel: text('OPENCODE_MODEL_BRIEF', 'opencode-go/deepseek-v4.1-flash'),
    fastModel: text('OPENCODE_MODEL_FAST', 'opencode-go/hy4-flash'),
    timeoutMs: integer('AI_TIMEOUT_MS', 25_000),
    totalDeadlineMs: integer('AI_TOTAL_DEADLINE_MS', 45_000),
    dailyBudgetUsd: decimal('AI_DAILY_BUDGET_USD', 5)
  }
} as const;
