import { existsSync } from 'node:fs';

// Local dev: load .env without adding a dependency. Docker injects env vars directly.
// .env.local is loaded first so a local override (e.g. RELAXED_TRADES, OpenCode
// shim URL) wins over .env; process.loadEnvFile never overwrites existing vars.
// Tests must not inherit local overrides (relaxed mode/monitor flags).
const envFiles = process.env.NODE_ENV === 'test' ? ['.env'] : ['.env.local', '.env'];
for (const file of envFiles) {
  if (existsSync(file)) process.loadEnvFile(file);
}

export type EnvName = 'demo' | 'prod';
export type UniverseMode = 'exec' | 'intersection' | 'data';

const text = (key: string, fallback = ''): string => {
  const value = process.env[key];
  return value && value.trim() ? value.trim() : fallback;
};

const integer = (key: string, fallback: number): number => {
  const value = Number(text(key, ''));
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
};

/** Like integer but 0 is meaningful (disable / no limit). */
const whole = (key: string, fallback: number): number => {
  const raw = text(key, '');
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
};

const decimal = (key: string, fallback: number): number => {
  const raw = text(key, '');
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const oneOf = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const value = text(key, fallback) as T;
  return allowed.includes(value) ? value : fallback;
};

const boolean = (key: string, fallback: boolean): boolean => {
  const value = text(key, '').toLowerCase();
  if (!value) return fallback;
  return value === 'true' || value === '1';
};

const nodeEnv = oneOf('NODE_ENV', ['development', 'production', 'test'] as const, 'development');

export const config = {
  env: nodeEnv,
  isProd: nodeEnv === 'production',
  host: text('HOST', '127.0.0.1'),
  port: integer('PORT', 8787),
  controlToken: text('CONTROL_TOKEN'),
  logLevel: text('LOG_LEVEL', 'info'),
  dataFreshnessMs: integer('DATA_FRESHNESS_MS', 60_000),

  dataEnv: oneOf<EnvName>('DATA_ENV', ['demo', 'prod'], 'prod'),
  execEnv: oneOf<EnvName>('EXEC_ENV', ['demo', 'prod'], 'demo'),
  /** Universe source for the market scan. Signals belong to DATA_ENV, not the order venue. */
  scanEnv: oneOf<EnvName>('SCAN_ENV', ['demo', 'prod'], 'prod'),
  universeMode: oneOf<UniverseMode>('UNIVERSE_MODE', ['exec', 'intersection', 'data'], 'exec'),
  minQuoteVolume: decimal('MIN_QUOTE_VOLUME', 30_000_000),
  universeMinAgeDays: integer('UNIVERSE_MIN_AGE_DAYS', 30),
  universeRefreshMs: integer('UNIVERSE_REFRESH_MS', 900_000),
  metadataTtlMs: integer('METADATA_TTL_MS', 900_000),
  execMode: oneOf('EXEC_MODE', ['paper', 'live'] as const, 'paper'),
  /** Local/relaxed mode: market entry instead of maker limit + polling. */
  marketEntry: boolean('ENTRY_MARKET', false),
  /**
   * Relaxed trader mode: any candidate with >= RELAXED_MIN_GATES gets a ticket
   * even when hard gates fail, and AI vetoes are advisory. Local opt-in.
   */
  relaxedTrades: boolean('RELAXED_TRADES', false),
  relaxedMinGates: whole('RELAXED_MIN_GATES', 5),
  /**
   * Horizons that produce no ticket at all (ops switch, e.g. "8-24h" after its
   * 8 trades averaged -0.29R at PF 0.17). Empty = every horizon is allowed.
   */
  disabledBuckets: text('DISABLED_BUCKETS', '')
    .split(',').map((value) => value.trim()).filter(Boolean),
  bounceEnabled: boolean('BOUNCE_ENABLED', false),
  monitorEnabled: boolean('MONITOR_ENABLED', false),
  /** D-01: when false, monitor classifies/alert only; time-stop and checkpoints still run. */
  monitorActionsEnabled: boolean('MONITOR_ACTIONS_ENABLED', false),
  /** Max live positions on one side; correlated crypto shorts are one BTC-beta bet. 0 = off. */
  maxSameSidePositions: whole('MAX_SAME_SIDE_POSITIONS', 2),
  /** Parallel tickets allowed; the rules' cap (4) unless ops overrides it. */
  maxOpenPositions: whole('MAX_OPEN_POSITIONS', 4),
  monitorIntervalMs: integer('MONITOR_INTERVAL_MS', 15_000),
  /** D2-only checkpoint: cut when structure breaks (closed 15m) or R < -hardR. */
  checkpointStructure: boolean('CHECKPOINT_STRUCTURE', true),
  checkpointHardR: decimal('CHECKPOINT_HARD_R', 0.5),
  /** Detector reads closed bars; sampling it every 15s only burns API weight. */
  monitorDetectEveryMs: whole('MONITOR_DETECT_EVERY_MS', 60_000),
  streamTickMs: integer('STREAM_TICK_MS', 1_000),
  streamWsEnabled: boolean('STREAM_WS_ENABLED', true),
  positionsPollMs: whole('POSITIONS_POLL_MS', 3_000),

  // Market scan: background sweep + live progress. 0 interval/limit = off/all.
  scan: {
    enabled: boolean('SCAN_ENABLED', true),
    intervalMs: whole('SCAN_INTERVAL_MS', 900_000),
    cacheMs: integer('SCAN_CACHE_MS', 60_000),
    hours: integer('SCAN_HOURS', 8),
    limit: whole('SCAN_LIMIT', 0),
    concurrency: integer('SCAN_CONCURRENCY', 8),
    requestGapMs: whole('SCAN_REQUEST_GAP_MS', 0)
  },

  auth: {
    /** One account only; session lifetime for the browser cookie. */
    sessionDays: integer('AUTH_SESSION_DAYS', 7),
    cookieSecure: boolean('AUTH_COOKIE_SECURE', false)
  },

  db: {
    host: text('DB_HOST', '127.0.0.1'),
    port: integer('DB_PORT', 3306),
    name: text('DB_NAME', 'copilot'),
    user: text('DB_USER', 'copilot'),
    password: text('DB_PASSWORD')
  },
  binance: {
    prodBaseUrl: text('BINANCE_PROD_BASE_URL', 'https://fapi.binance.com').replace(/\/+$/, ''),
    demoBaseUrl: text('BINANCE_DEMO_BASE_URL', 'https://demo-fapi.binance.com').replace(/\/+$/, ''),
    wsUrl: text('BINANCE_WS_URL', 'wss://fstream.binance.com').replace(/\/+$/, ''),
    apiKey: text('BINANCE_API_KEY'),
    apiSecret: text('BINANCE_API_SECRET'),
    /** Weight budget per minute per host; Binance allows 2400, keep 50% headroom. */
    weightPerMinute: whole('BINANCE_WEIGHT_PER_MINUTE', 1_200),
    maxRequestsPerSecond: integer('BINANCE_MAX_RPS', 10)
  },
  ai: {
    opencodeBin: text('OPENCODE_BIN', 'opencode'),
    briefModel: text('OPENCODE_MODEL_BRIEF', 'opencode-go/deepseek-v4.1-flash'),
    fastModel: text('OPENCODE_MODEL_FAST', 'opencode-go/hy4-flash'),
    timeoutMs: integer('AI_TIMEOUT_MS', 25_000),
    totalDeadlineMs: integer('AI_TOTAL_DEADLINE_MS', 45_000),
    /**
     * A ticket + risks needs more than 900 tokens; reasoning models also spend
     * output tokens on hidden reasoning, so 3000 left the critic with empty
     * content. 6000 keeps JSON answers whole without changing cost materially.
     */
    maxTokens: integer('AI_MAX_TOKENS', 6_000),
    dailyBudgetUsd: decimal('AI_DAILY_BUDGET_USD', 5),
    /** Chat agent loop: model chooses tools, code executes them. */
    agentModel: text('AI_MODEL_AGENT', 'opencode-go/deepseek-v4.1-flash'),
    agentMaxSteps: integer('AGENT_MAX_STEPS', 10),
    /** When false, plans use gates/risk only (no analyst/critic). */
    reviewEnabled: boolean('AI_REVIEW_ENABLED', true)
  },
  news: {
    rssUrl: text('NEWS_RSS_URL'),
    source: text('NEWS_RSS_SOURCE', 'rss'),
    refreshMs: integer('NEWS_REFRESH_MS', 60_000)
  },
  search: {
    provider: oneOf('SEARCH_PROVIDER', ['none', 'searxng'] as const, 'searxng'),
    url: text('SEARCH_URL', 'http://searxng:8080/search?q={query}&format=json'),
    apiKey: text('SEARCH_API_KEY')
  }
} as const;

export function baseUrl(env: EnvName): string {
  return env === 'prod' ? config.binance.prodBaseUrl : config.binance.demoBaseUrl;
}

/** Pure validator so it can be unit-tested without touching process.env. */
export function validateConfig(env: NodeJS.ProcessEnv): string[] {
  const errors: string[] = [];
  const required = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
  for (const key of required) {
    if (!env[key]?.trim()) errors.push(`thiếu ${key}`);
  }
  const nodeEnv = env.NODE_ENV?.trim() || 'development';
  if (nodeEnv === 'production') {
    for (const key of ['CONTROL_TOKEN', 'BINANCE_API_KEY', 'BINANCE_API_SECRET']) {
      if (!env[key]?.trim()) errors.push(`production cần ${key}`);
    }
  }
  const dataEnv = env.DATA_ENV?.trim() || 'prod';
  const execEnv = env.EXEC_ENV?.trim() || 'demo';
  if (!['demo', 'prod'].includes(dataEnv)) errors.push('DATA_ENV phải là demo|prod');
  if (!['demo', 'prod'].includes(execEnv)) errors.push('EXEC_ENV phải là demo|prod');
  if (dataEnv === 'demo' && execEnv === 'prod') errors.push('DATA_ENV=demo với EXEC_ENV=prod không hợp lệ');
  const mode = env.UNIVERSE_MODE?.trim() || 'exec';
  if (!['exec', 'intersection', 'data'].includes(mode)) errors.push('UNIVERSE_MODE phải là exec|intersection|data');
  return errors;
}

export function assertConfig(): void {
  const errors = validateConfig(process.env);
  if (errors.length) throw new Error(`config không hợp lệ: ${errors.join('; ')}`);
}

/** Never log a raw secret; keep only the last 4 chars. */
export function maskSecret(value: string): string {
  if (!value) return '';
  return value.length <= 4 ? '****' : `****${value.slice(-4)}`;
}
