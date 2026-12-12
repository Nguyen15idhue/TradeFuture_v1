import Fastify from 'fastify';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { assertConfig, config, maskSecret } from './config.js';
import { AuthError, authService } from './auth.js';
import { checkDb, closeDb, pool } from './db.js';
import { runMigrations } from './migrate.js';
import { audit } from './audit.js';
import { logger, maskUrl, recentLogs } from './util/logger.js';
import { clientFor } from './binance.js';
import { UniverseService, isStale, type UniverseSnapshot } from './universe.js';
import { FactPackService } from './factpack.js';
import { CorrelationService } from './features/correlation.js';
import { saveFactPack } from './store/factpacks.js';
import { aiMetrics } from './ai/metrics.js';
import { runAiReview } from './ai/index.js';
import { runOnEvent } from './ai/onEvent.js';
import { aiEndpoint, describeFetchError, modelFor, providerFromEnv } from './ai/provider.js';
import { PlanStore } from './commands/planStore.js';
import { UniverseScanner } from './commands/scan.js';
import { ScanService, smallUniverseNote } from './commands/scanService.js';
import { CandleService } from './store/candleService.js';
import { BinanceLimiter } from './util/binanceLimiter.js';
import { loadRateBan, saveRateBan } from './store/rateLimits.js';
import { PriceFeed } from './stream/priceFeed.js';
import { CommandService } from './commands/service.js';
import { privateClientFromEnv, type AlgoRow, type PositionRow } from './exchange/private.js';
import { AlertBus } from './alerts.js';
import { ExecutionService } from './execution/executor.js';
import { KillSwitch } from './execution/killSwitch.js';
import { Monitor } from './execution/monitor.js';
import { DetectorService } from './execution/detectorService.js';
import { Journal } from './journal.js';
import { computeMetrics, dedupeTradeClosedEntries, filterTrades, groupMetrics, tradesFromJournal } from './analytics/metrics.js';
import { buildReport, parsePeriod, periodStart, tradeViews } from './analytics/report.js';
import { calibrate } from './analytics/calibration.js';
import { closedBars, parseKline } from './collectors/klines.js';
import { NewsService } from './collectors/news.js';
import { RateLimiter } from './util/rateLimit.js';
import { SlowClock } from './slowClock.js';
import { StreamHub } from './realtime.js';
import { breadthStore } from './breadth.js';
import { AskService } from './chat/askService.js';
import { ExecuteService } from './chat/executeService.js';
import { DraftStore } from './chat/drafts.js';
import { ChatService } from './chat/chatService.js';
import { parseChatMode } from './chat/chatService.js';
import { AgentService } from './chat/agent.js';
import { ChatHistoryStore } from './chat/history.js';
import { createAgentTools } from './chat/tools.js';
import type { EnvName } from './config.js';

assertConfig();

/**
 * One limiter per host: a prod IP ban must never block demo orders.
 * The bucket keeps this process at ≤50% of Binance's 2400 weight/min.
 */
const limiters: Record<EnvName, BinanceLimiter> = {
  prod: new BinanceLimiter({
    weightPerMinute: config.binance.weightPerMinute,
    maxRequestsPerSecond: config.binance.maxRequestsPerSecond,
    onBan: (until) => { void saveRateBan('prod', until); }
  }),
  demo: new BinanceLimiter({
    weightPerMinute: config.binance.weightPerMinute,
    maxRequestsPerSecond: config.binance.maxRequestsPerSecond,
    onBan: (until) => { void saveRateBan('demo', until); }
  })
};

const clients = {
  [config.dataEnv]: clientFor(config.dataEnv, { limiter: limiters[config.dataEnv] }),
  [config.execEnv]: clientFor(config.execEnv, { limiter: limiters[config.execEnv] })
} as Record<EnvName, ReturnType<typeof clientFor>>;

const slowClock = new SlowClock();

const universeService = new UniverseService({
  clients,
  dataEnv: config.dataEnv,
  execEnv: config.execEnv,
  ttlMs: config.universeRefreshMs,
  minQuoteVolume: config.minQuoteVolume,
  minAgeDays: config.universeMinAgeDays,
  slowClock
});

const newsService = new NewsService({ url: config.news.rssUrl, source: config.news.source });
void newsService.refresh();
const newsTimer = setInterval(() => { void newsService.refresh(); }, config.news.refreshMs);
newsTimer.unref?.();

const journal = new Journal();
const factPackService = new FactPackService({
  client: clients[config.dataEnv],
  dataEnv: config.dataEnv,
  execEnv: config.execEnv,
  universe: universeService,
  correlation: new CorrelationService(clients[config.dataEnv]),
  news: newsService,
  slowClock,
  breadth: () => breadthStore.snapshot(),
  journal
});

/**
 * EXEC_ENV price tick for moved stop orders. Universe metadata is cached, so a
 * move does not pay a fact-pack rebuild; the fact pack is only a fallback.
 */
const tickCache = new Map<string, number>();
const tickSizeFor = async (symbol: string): Promise<number | null> => {
  const cached = tickCache.get(symbol);
  if (cached && cached > 0) return cached;
  let tick: number | null = null;
  try {
    const snapshot = await universeService.get(config.execEnv);
    tick = snapshot.entries.find((entry) => entry.symbol === symbol)?.filters.tickSize ?? null;
  } catch (error) {
    logger.warn('tick_size_universe_failed', { symbol, error });
  }
  if (!tick) {
    try { tick = (await factPackService.build(symbol)).contract?.tickSize ?? null; } catch { /* keep null */ }
  }
  if (tick && tick > 0) tickCache.set(symbol, tick);
  return tick;
};

const plans = new PlanStore(true);
const candleService = new CandleService({ client: clients[config.dataEnv], env: config.dataEnv });
const scanner = new UniverseScanner(clients[config.dataEnv], Date.now, candleService);
const scanService = new ScanService({
  universe: universeService,
  scanner,
  scanEnv: config.scanEnv,
  intervalMs: config.scan.enabled ? config.scan.intervalMs : 0,
  cacheTtlMs: config.scan.cacheMs,
  limit: config.scan.limit,
  defaultHours: config.scan.hours,
  concurrency: config.scan.concurrency,
  requestGapMs: config.scan.requestGapMs,
  onResult: (rows, hours, at) => {
    breadthStore.record(rows, hours, at);
    slowClock.bump();
  }
});
const privateClient = privateClientFromEnv(limiters[config.execEnv]);

/**
 * The demo all-symbol `/openAlgoOrders` endpoint sometimes hangs for ~25s and
 * sometimes returns [] while per-symbol orders exist. Give the all-symbol call a
 * short budget and fall back to per-symbol so the monitor/status never stall.
 */
async function loadOpenAlgos(
  client: NonNullable<typeof privateClient>,
  positions: PositionRow[],
  extraSymbols: string[] = [],
  previous: AlgoRow[] = []
): Promise<AlgoRow[]> {
  let algos: AlgoRow[] = [];
  try {
    algos = await client.getOpenAlgos(undefined, { timeoutMs: 4_000, retries: 0 });
  } catch {
    algos = [];
  }
  if (algos.length) return algos;
  const symbols = new Set<string>([...positions.map((row) => row.symbol), ...extraSymbols]);
  const results = await Promise.all([...symbols].map(async (symbol) => {
    try {
      return [symbol, await client.getOpenAlgos(symbol, { timeoutMs: 15_000, retries: 0 })] as const;
    } catch {
      // Unknown, not "no protection": keep the last known list for this symbol.
      return [symbol, null] as const;
    }
  }));
  return results.flatMap(([symbol, list]) => list ?? previous.filter((algo) => algo.symbol === symbol));
}

/**
 * Binance demo from the VPS occasionally times out for 10–15s. The UI must not
 * wait on that: keep the last good snapshot and refresh it in the background.
 */
let statusCache: { at: number; positions: PositionRow[]; algos: AlgoRow[]; refreshing: boolean } | null = null;
let ordersCache: { at: number; orders: unknown[]; refreshing: boolean } | null = null;

function bustExchangeCache(): void {
  statusCache = null;
  ordersCache = null;
}

async function refreshStatusCache(): Promise<void> {
  if (!privateClient) return;
  if (!statusCache) statusCache = { at: 0, positions: [], algos: [], refreshing: false };
  if (statusCache.refreshing) return;
  statusCache.refreshing = true;
  try {
    const positions = await privateClient.getPositions();
    // The demo all-symbol /openAlgoOrders can return [] or hang while per-symbol
    // orders exist; loadOpenAlgos bounds it and falls back before showing "0 algo".
    const live = plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER');
    const algos = await loadOpenAlgos(privateClient, positions, live.map((plan) => plan.plan.symbol), statusCache?.algos ?? []);
    statusCache = { at: Date.now(), positions, algos, refreshing: false };
  } catch (error) {
    statusCache.refreshing = false;
    logger.warn('status_cache_refresh_failed', { error });
  }
}

async function readStatusCache(waitMs = 2_500): Promise<{ positions: PositionRow[]; algos: AlgoRow[]; at: number; stale: boolean }> {
  if (!privateClient) return { positions: [], algos: [], at: 0, stale: false };
  if (!statusCache) {
    // The SSE loop already polls positions every few seconds; use it as the
    // immediate fast path instead of making the first HTTP request wait.
    const realtime = streamHub.positionsSnapshot();
    statusCache = realtime.positions.length > 0
      ? { at: realtime.at, positions: realtime.positions, algos: [], refreshing: false }
      : { at: 0, positions: [], algos: [], refreshing: false };
    // Cold start: wait for the real exchange read instead of returning
    // "0 algos" (the demo API takes ~15s here). This branch runs once.
    const budget = statusCache.at === 0 || statusCache.algos.length === 0 ? Math.max(waitMs, 20_000) : waitMs;
    await Promise.race([
      refreshStatusCache(),
      new Promise<void>((resolve) => setTimeout(resolve, budget))
    ]);
  } else if (Date.now() - statusCache.at > 5_000 && !statusCache.refreshing) {
    void refreshStatusCache();
  }
  if (statusCache && statusCache.algos.length === 0 && !statusCache.refreshing) {
    void refreshStatusCache();
  }
  const snapshot = statusCache;
  return {
    positions: snapshot?.positions ?? [],
    algos: snapshot?.algos ?? [],
    at: snapshot?.at ?? 0,
    stale: !snapshot || snapshot.at === 0 || Date.now() - snapshot.at > 15_000
  };
}

async function refreshOrdersCache(): Promise<void> {
  if (!privateClient) return;
  if (!ordersCache) ordersCache = { at: 0, orders: [], refreshing: false };
  if (ordersCache.refreshing) return;
  ordersCache.refreshing = true;
  try {
    ordersCache = { at: Date.now(), orders: await privateClient.getOpenOrders(), refreshing: false };
  } catch (error) {
    ordersCache.refreshing = false;
    logger.warn('orders_cache_refresh_failed', { error });
  }
}

async function readOrdersCache(waitMs = 1_500): Promise<{ orders: unknown[]; at: number; stale: boolean }> {
  if (!privateClient) return { orders: [], at: 0, stale: false };
  if (!ordersCache) {
    ordersCache = { at: 0, orders: [], refreshing: false };
    await Promise.race([
      refreshOrdersCache(),
      new Promise<void>((resolve) => setTimeout(resolve, waitMs))
    ]);
  } else if (Date.now() - ordersCache.at > 10_000 && !ordersCache.refreshing) {
    void refreshOrdersCache();
  }
  const snapshot = ordersCache;
  return {
    orders: snapshot?.orders ?? [],
    at: snapshot?.at ?? 0,
    stale: !snapshot || snapshot.at === 0 || Date.now() - snapshot.at > 30_000
  };
}

const priceFeed = config.streamWsEnabled && config.dataEnv === 'prod'
  ? new PriceFeed({ baseUrl: config.binance.wsUrl })
  : null;
const alerts = new AlertBus();
const killSwitch = new KillSwitch();
const detector = new DetectorService({ client: clients[config.dataEnv], factPack: factPackService });
const executor = privateClient ? new ExecutionService({ client: privateClient, alerts, journal, marketEntry: config.marketEntry }) : null;
const monitor = privateClient
  ? new Monitor({
      client: privateClient,
      plans,
      alerts,
      killSwitch,
      intervalMs: config.monitorIntervalMs,
      detectEveryMs: config.monitorDetectEveryMs,
      journal,
      actionsEnabled: config.monitorActionsEnabled,
      tickSize: tickSizeFor,
      checkpointStructure: config.checkpointStructure,
      checkpointHardR: config.checkpointHardR,
      detect: (plan) => detector.detect(plan),
      aiOnEvent: async (plan, event) => {
        try {
          const pack = await factPackService.build(plan.symbol);
          const result = await runOnEvent({ pack, event, provider: providerFromEnv('analyst'), model: modelFor('analyst') });
          return { action: result.action, reason: result.reason, fallback: result.fallback };
        } catch {
          return { action: 'HOLD', reason: 'AI unavailable', fallback: true };
        }
      },
      market: async (symbol) => {
        try {
          const pack = await factPackService.build(symbol);
          const low = pack.structure.donchian20Low;
          const high = pack.structure.donchian20High;
          const atr = pack.structure.atr1h;
          if (low === null || high === null || atr === null) return null;
          return { donchian20Low: low, donchian20High: high, atr1h: atr };
        } catch {
          return null;
        }
      },
      // A-03: last trade + last closed 15m bar from DATA_ENV; mark is never a decision price.
      // WS aggTrade first: the REST ban blocked checkpoints even though the
      // websocket stream (not covered by the REST ban) kept running.
      price: async (symbol) => {
        let closed15m: { closeTime: number; close: number } | null = null;
        try {
          const bars = await candleService.history(symbol, '15m', 2);
          const bar = bars.at(-1);
          if (bar) closed15m = { closeTime: bar.t, close: bar.c };
        } catch {
          closed15m = null;
        }
        const ws = priceFeed?.get(symbol);
        if (ws && ws.lastTradeTs && Date.now() - ws.lastTradeTs <= 30_000 && ws.last > 0) {
          return { last: ws.last, closed15m };
        }
        try {
          const [trades, klines] = await Promise.all([
            clients[config.dataEnv].getAggTrades(symbol, 1),
            clients[config.dataEnv].getKlines(symbol, '15m', { limit: 2 })
          ]);
          const last = Number(trades.at(-1)?.p ?? 0);
          if (!(last > 0)) return null;
          const bar = closedBars(klines.map(parseKline), Date.now()).at(-1);
          return { last, closed15m: bar ? { closeTime: bar.closeTime, close: bar.c } : closed15m };
        } catch {
          // A REST ban must not blank a fresh websocket price.
          if (ws && ws.last > 0) return { last: ws.last, closed15m };
          return null;
        }
      }
    })
  : null;
const execPrice = async (symbol: string, side: 1 | -1): Promise<number | null> => {
  const raw = await clients[config.execEnv].getBookTicker(symbol);
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row) return null;
  const value = side === 1 ? Number(row.askPrice) : Number(row.bidPrice);
  return Number.isFinite(value) && value > 0 ? value : null;
};
const aiReview = config.ai.reviewEnabled
  ? async (pack: Parameters<typeof runAiReview>[0]['pack'], planResult: Parameters<typeof runAiReview>[0]['planResult']) => runAiReview({
      pack,
      planResult,
      analystProvider: providerFromEnv('analyst'),
      criticProvider: providerFromEnv('critic'),
      timeoutMs: config.ai.timeoutMs
    })
  : undefined;
const commandService = new CommandService({
  universe: universeService,
  factPack: factPackService,
  plans,
  scanner,
  privateClient,
  equity: 4855,
  paper: config.execMode !== 'live',
  executor,
  killSwitch,
  journal,
  slowClock,
  execPrice,
  aiReview
});
const readPositions = privateClient
  ? async () => {
      const positions = await privateClient.getPositions();
      const live = plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER');
      const algos = await loadOpenAlgos(privateClient, positions, live.map((plan) => plan.plan.symbol));
      return { positions, algos };
    }
  : undefined;
const askService = new AskService({
  universe: universeService,
  factPack: factPackService,
  plans,
  scanner,
  scan: scanService,
  aiReview,
  positions: readPositions,
  journal,
  equity: 4855,
  slowClock
});
const executeService = new ExecuteService(askService, {
  universe: universeService,
  factPack: factPackService,
  plans,
  scanner,
  scan: scanService,
  aiReview,
  positions: readPositions,
  journal,
  equity: 4855,
  slowClock,
  executor,
  privateClient,
  killSwitch,
  paper: config.execMode !== 'live',
  execPrice
});
const drafts = new DraftStore();
const chatHistory = new ChatHistoryStore();
const agentTools = createAgentTools({
  read: {
    universe: universeService,
    factPack: factPackService,
    plans,
    scanner,
    scan: scanService,
    aiReview,
    positions: readPositions,
    journal,
    equity: 4855,
    slowClock
  },
  execute: executeService,
  drafts
});
const chatAgent = new AgentService({
  provider: providerFromEnv('analyst'),
  model: config.ai.agentModel,
  askTools: agentTools.filter((tool) => !tool.write),
  executeTools: agentTools,
  timeoutMs: config.ai.timeoutMs,
  maxSteps: config.ai.agentMaxSteps
});
const chatService = new ChatService(chatAgent, executeService, drafts, chatHistory);
const streamHub = new StreamHub({
  dataClient: clients[config.dataEnv],
  privateClient,
  plans,
  alerts,
  killSwitch,
  slowClock,
  scan: () => scanService.view(),
  prices: priceFeed
    ? { get: (symbol) => priceFeed.get(symbol), watch: (symbols) => priceFeed.watch(symbols) }
    : undefined,
  restFallbackMs: priceFeed ? 3_000 : 0,
  positionsPollMs: config.positionsPollMs,
  tickMs: config.streamTickMs
});
scanService.subscribe((event) => streamHub.publish({ type: 'scan', data: event.view }));
const chatLimiter = new RateLimiter(30, 60_000);

const summarize = (snapshot: UniverseSnapshot) => ({
  env: snapshot.env,
  at: snapshot.at,
  asOf: snapshot.at,
  // Universe snapshots refresh on their own TTL, not the 60s price freshness rule.
  stale: isStale(snapshot, config.universeRefreshMs),
  counts: snapshot.counts,
  universeHash: snapshot.universeHash,
  entries: snapshot.entries
});

const app = Fastify({
  logger: { level: config.logLevel },
  trustProxy: true,
  bodyLimit: 1_048_576
});

const requestStarted = new WeakMap<object, number>();

const AUTH_COOKIE = 'copilot_session';
const authAttempts = new Map<string, { count: number; resetAt: number }>();

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
}

function sessionCookie(token: string, maxAgeSec: number): string {
  return `${AUTH_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${config.auth.cookieSecure ? '; Secure' : ''}`;
}

function clearSessionCookie(): string {
  return `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.auth.cookieSecure ? '; Secure' : ''}`;
}

function allowAuthAttempt(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, { count: 1, resetAt: now + 5 * 60_000 });
    return true;
  }
  if (entry.count >= 10) return false;
  entry.count += 1;
  return true;
}

app.addHook('onRequest', async (request) => {
  requestStarted.set(request, Date.now());
});

app.addHook('onResponse', async (request, reply) => {
  const ms = Date.now() - (requestStarted.get(request) ?? Date.now());
  app.log.info(
    {
      reqId: request.id,
      method: request.method,
      url: maskUrl(request.raw.url ?? ''),
      status: reply.statusCode,
      ms
    },
    'request'
  );
});

await app.register(fastifyCompress);

app.addHook('onSend', async (_request, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
});

app.addHook('onRequest', async (request, reply) => {
  const url = request.raw.url ?? '';
  if (url.startsWith('/api/chat') || url.startsWith('/api/enter')) {
    if (!chatLimiter.allow(request.ip)) {
      return reply.code(429).send({ error: 'rate_limited' });
    }
  }
  // Match only the exact health path; a prefix check would leave /api/health* unprotected.
  const pathname = (url.split('?')[0] ?? '').replace(/\/+$/, '');
  if (!pathname.startsWith('/api/') || pathname === '/api/health' || pathname.startsWith('/api/auth/')) return;

  const header = request.headers['x-control-token'];
  const queryToken = (request.query as { token?: string } | undefined)?.token;
  const provided = Array.isArray(header) ? header[0] : header;

  // API scripts may keep using CONTROL_TOKEN; browsers use the session cookie.
  if (config.controlToken && (provided === config.controlToken || queryToken === config.controlToken)) return;

  const sessionToken = cookieValue(request.headers.cookie, AUTH_COOKIE);
  if (sessionToken) {
    try {
      const user = await authService.session(sessionToken);
      if (user) {
        (request as typeof request & { authUser?: { username: string } }).authUser = user;
        return;
      }
    } catch (error) {
      logger.warn('auth_session_failed', { error });
    }
  }
  return reply.code(401).send({ error: 'unauthorized' });
});

app.get('/api/health', async (_request, reply) => {
  const dbOk = await checkDb();
  if (!dbOk) reply.code(503);
  return {
    ok: dbOk,
    db: dbOk ? 'ok' : 'down',
    env: config.env,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    relaxedTrades: config.relaxedTrades,
    relaxedMinGates: config.relaxedMinGates,
    marketEntry: config.marketEntry,
    ai: {
      reviewEnabled: config.ai.reviewEnabled,
      configured: Boolean(aiEndpoint())
    },
    ts: Date.now()
  };
});

app.get('/api/auth/me', async (request) => {
  const sessionToken = cookieValue(request.headers.cookie, AUTH_COOKIE);
  const sessionUser = sessionToken ? await authService.session(sessionToken).catch(() => null) : null;
  const header = request.headers['x-control-token'];
  const queryToken = (request.query as { token?: string } | undefined)?.token;
  const provided = Array.isArray(header) ? header[0] : header;
  const tokenOk = Boolean(config.controlToken && (provided === config.controlToken || queryToken === config.controlToken));
  const setup = await authService.hasUser().catch(() => false);
  return {
    ok: true,
    setup,
    authenticated: Boolean(sessionUser),
    tokenValid: tokenOk,
    user: sessionUser
  };
});

app.post('/api/auth/setup', async (request, reply) => {
  if (!allowAuthAttempt(request.ip)) {
    reply.code(429);
    return { ok: false, code: 'RATE_LIMITED', reply: 'Thử lại sau vài phút.' };
  }
  const body = (request.body ?? {}) as { username?: unknown; password?: unknown };
  try {
    const session = await authService.setup(body.username, body.password, {
      ip: request.ip,
      userAgent: String(request.headers['user-agent'] ?? '')
    });
    reply.header('set-cookie', sessionCookie(session.token, config.auth.sessionDays * 86_400));
    return { ok: true, user: session.user, expiresAt: session.expiresAt };
  } catch (error) {
    const authError = error instanceof AuthError ? error : new AuthError('AUTH_FAILED', 'Không tạo được tài khoản');
    reply.code(authError.code === 'ALREADY_SETUP' ? 409 : 400);
    return { ok: false, code: authError.code, reply: authError.message };
  }
});

app.post('/api/auth/login', async (request, reply) => {
  if (!allowAuthAttempt(request.ip)) {
    reply.code(429);
    return { ok: false, code: 'RATE_LIMITED', reply: 'Sai quá nhiều lần, thử lại sau vài phút.' };
  }
  const body = (request.body ?? {}) as { username?: unknown; password?: unknown };
  try {
    const session = await authService.login(body.username, body.password, {
      ip: request.ip,
      userAgent: String(request.headers['user-agent'] ?? '')
    });
    authAttempts.delete(request.ip);
    reply.header('set-cookie', sessionCookie(session.token, config.auth.sessionDays * 86_400));
    return { ok: true, user: session.user, expiresAt: session.expiresAt };
  } catch (error) {
    const authError = error instanceof AuthError ? error : new AuthError('AUTH_FAILED', 'Không đăng nhập được');
    reply.code(authError.code === 'INVALID_CREDENTIALS' ? 401 : 400);
    return { ok: false, code: authError.code, reply: authError.message };
  }
});

app.post('/api/auth/logout', async (request, reply) => {
  const sessionToken = cookieValue(request.headers.cookie, AUTH_COOKIE);
  await authService.logout(sessionToken);
  reply.header('set-cookie', clearSessionCookie());
  return { ok: true };
});

app.get('/api/universe', async (request, reply) => {
  const query = request.query as { env?: string; refresh?: string; limit?: string };
  const force = query.refresh === '1';
  const limit = Math.max(1, Math.min(1000, Number(query.limit ?? 200)));
  try {
    if (query.env === 'both') {
      const { data, exec, diff } = await universeService.getBoth(force);
      return {
        at: Date.now(),
        dataEnv: config.dataEnv,
        execEnv: config.execEnv,
        data: { ...summarize(data), entries: data.entries.slice(0, limit) },
        exec: { ...summarize(exec), entries: exec.entries.slice(0, limit) },
        diff
      };
    }
    const env = query.env === 'data' ? config.dataEnv : config.execEnv;
    const snapshot = await universeService.get(env, force);
    return { ...summarize(snapshot), entries: snapshot.entries.slice(0, limit) };
  } catch (error) {
    reply.code(502);
    return { error: 'universe_unavailable', message: error instanceof Error ? error.message : 'unknown' };
  }
});

app.get('/api/ops/env-diff', async (_request, reply) => {
  try {
    const { diff } = await universeService.getBoth(true);
    return { at: Date.now(), dataEnv: config.dataEnv, execEnv: config.execEnv, diff };
  } catch (error) {
    reply.code(502);
    return { error: 'env_diff_unavailable', message: error instanceof Error ? error.message : 'unknown' };
  }
});

app.get('/api/fact/:symbol', async (request, reply) => {
  const { symbol } = request.params as { symbol: string };
  try {
    const pack = await factPackService.build(symbol.toUpperCase());
    try {
      await saveFactPack(pack);
    } catch (error) {
      app.log.warn({ error, symbol }, 'fact_pack_save_failed');
    }
    return pack;
  } catch (error) {
    reply.code(502);
    return { error: 'factpack_unavailable', message: error instanceof Error ? error.message : 'unknown' };
  }
});

app.get('/api/ops/ai-metrics', async () => {
  const summary = aiMetrics.summary();
  return {
    at: Date.now(),
    summary,
    overBudget: summary.dailyCostUsd > config.ai.dailyBudgetUsd,
    samples: aiMetrics.snapshot().slice(-20)
  };
});

/** Reachability probe: a chat can only work when this returns ok:true. */
app.get('/api/ops/ai-health', async () => {
  const endpoint = aiEndpoint();
  if (!endpoint) {
    return { at: Date.now(), ok: false, code: 'AI_NOT_CONFIGURED', reply: 'thiếu AI_BASE_URL/AI_API_KEY' };
  }
  const started = Date.now();
  try {
    const response = await fetch(`${endpoint.baseUrl}/models`, {
      headers: { authorization: `Bearer ${endpoint.apiKey}` },
      signal: AbortSignal.timeout(3_000)
    });
    return {
      at: Date.now(),
      ok: response.ok,
      status: response.status,
      ms: Date.now() - started,
      host: endpoint.host
    };
  } catch (error) {
    return {
      at: Date.now(),
      ok: false,
      code: 'AI_UNREACHABLE',
      ms: Date.now() - started,
      host: endpoint.host,
      error: describeFetchError(error)
    };
  }
});

const cleanSymbol = (value: unknown): string => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const cleanId = (value: unknown): string => String(value ?? '').replace(/[^A-Za-z0-9_]/g, '');
const cleanSession = (value: unknown): string => {
  const session = String(value ?? '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(session) ? session : 'default';
};

app.post('/api/chat', async (request, reply) => {
  const body = (request.body ?? {}) as { mode?: unknown; message?: unknown; sessionId?: unknown };
  const mode = parseChatMode(body.mode);
  if (!mode) {
    reply.code(400);
    return { error: 'bad_mode', reply: 'mode phải là ask|execute' };
  }
  if (typeof body.message !== 'string' || !body.message.trim()) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu message' };
  }
  return chatService.handle(mode, body.message, cleanSession(body.sessionId));
});

/**
 * Agent timeline as SSE: reasoning → tool_call → tool_result → answer → done.
 * The model decides the tools; this endpoint only forwards what happened.
 */
app.post('/api/chat/stream', async (request, reply) => {
  const body = (request.body ?? {}) as { mode?: unknown; message?: unknown; sessionId?: unknown };
  const mode = parseChatMode(body.mode);
  if (!mode || typeof body.message !== 'string' || !body.message.trim()) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'mode/message không hợp lệ' };
  }
  const sessionId = cleanSession(body.sessionId);
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  const send = (event: string, data: unknown): void => {
    try { raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client gone */ }
  };
  send('open', { ts: Date.now(), sessionId, mode });
  try {
    await chatService.handleStream(mode, body.message, (event) => send(event.type, event), sessionId);
  } catch (error) {
    send('error', { message: error instanceof Error ? error.message : 'unknown', ts: Date.now() });
  } finally {
    raw.end();
  }
});

app.get('/api/chat/sessions', async () => ({ at: Date.now(), sessions: await chatHistory.sessions(50) }));

app.get('/api/chat/sessions/:id', async (request) => {
  const { id } = request.params as { id: string };
  const sessionId = cleanSession(id);
  return {
    at: Date.now(),
    sessionId,
    summary: await chatHistory.summary(sessionId),
    messages: await chatHistory.messages(sessionId, 200)
  };
});

app.post('/api/chat/confirm', async (request, reply) => {
  const body = (request.body ?? {}) as { draftId?: unknown };
  const draftId = cleanId(body.draftId);
  if (!draftId) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu draftId' };
  }
  const result = await chatService.confirm(draftId);
  bustExchangeCache();
  return result;
});

app.post('/api/chat/cancel', async (request, reply) => {
  const body = (request.body ?? {}) as { draftId?: unknown };
  const draftId = cleanId(body.draftId);
  if (!draftId) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu draftId' };
  }
  return chatService.cancel(draftId);
});

app.get('/api/scan', async (request) => {
  const query = request.query as { limit?: string; rows?: string; refresh?: string; hours?: string };
  const limit = Math.max(1, Math.min(1000, Number(query.limit ?? 600) || 600));
  const rows = Math.max(1, Math.min(300, Number(query.rows ?? 120) || 120));
  const hours = Math.max(1, Math.min(48, Number(query.hours ?? 8) || 8));
  // Non-blocking: returns the last result immediately and refreshes in the
  // background, while progress streams over /api/stream as `scan` events.
  const result = scanService.query({ hours, limit, refresh: query.refresh === '1', rowLimit: rows });
  const total = result.data.universe?.total ?? result.data.total;
  return {
    ...result,
    data: {
      ...result.data,
      scanEnv: config.scanEnv,
      minQuoteVolume: config.minQuoteVolume,
      note: smallUniverseNote(total, config.minQuoteVolume)
    }
  };
});

app.get('/api/scan/status', async () => ({ at: Date.now(), ...scanService.view() }));

app.get('/api/candles/:symbol', async (request, reply) => {
  const { symbol } = request.params as { symbol: string };
  const query = request.query as { interval?: string; limit?: string };
  const allowed = new Set(['15m', '1h', '4h', '1d']);
  const interval = allowed.has(query.interval ?? '') ? (query.interval as string) : '1h';
  const limit = Math.max(10, Math.min(500, Number(query.limit ?? 160) || 160));
  try {
    const raw = await clients[config.dataEnv].getKlines(symbol.toUpperCase(), interval, { limit: limit + 1 });
    const bars = closedBars(raw.map(parseKline), Date.now()).slice(-limit);
    return { at: Date.now(), symbol: symbol.toUpperCase(), interval, bars };
  } catch (error) {
    reply.code(502);
    return { error: 'candles_unavailable', message: error instanceof Error ? error.message : 'unknown' };
  }
});

app.get('/api/alerts', async (request, reply) => {
  const query = request.query as { limit?: string; unacked?: string };
  const limit = Math.max(1, Math.min(200, Number(query.limit ?? 50) || 50));
  const unacked = query.unacked === '1';
  try {
    const [rows] = await pool.query(
      `SELECT id, ts, env, severity, kind, symbol, message, payload, ack_at AS ackAt
       FROM alerts ${unacked ? 'WHERE ack_at IS NULL' : ''} ORDER BY ts DESC LIMIT ?`,
      [limit]
    );
    return {
      at: Date.now(),
      asOf: Date.now(),
      stale: false,
      alerts: (rows as Array<Record<string, unknown>>).map((row) => ({
        id: Number(row.id),
        ts: Number(row.ts),
        env: String(row.env),
        severity: String(row.severity),
        kind: String(row.kind),
        symbol: row.symbol ? String(row.symbol) : null,
        message: String(row.message),
        payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload ?? {},
        ackAt: row.ackAt ? Number(row.ackAt) : null
      }))
    };
  } catch {
    reply.code(503);
    return { at: Date.now(), alerts: [], error: 'db_unavailable' };
  }
});

app.post('/api/alerts/:id/ack', async (request, reply) => {
  const id = Number((request.params as { id?: string }).id);
  if (!Number.isFinite(id) || id <= 0) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST' };
  }
  try {
    const [result] = await pool.execute('UPDATE alerts SET ack_at = ? WHERE id = ? AND ack_at IS NULL', [Date.now(), id]);
    return { ok: true, id, changed: Number((result as { affectedRows?: number }).affectedRows ?? 0) };
  } catch {
    reply.code(503);
    return { ok: false, code: 'db_unavailable' };
  }
});

app.get('/api/status', async () => {
  const snapshot = await readStatusCache();
  const newPlans = plans.list().filter((plan) => plan.status === 'NEW').length;
  return {
    ok: true,
    reply: `Positions ${snapshot.positions.length} | Algos ${snapshot.algos.length} | Plans ${newPlans} NEW`,
    data: {
      asOf: snapshot.at || Date.now(),
      stale: snapshot.stale,
      positions: snapshot.positions,
      algos: snapshot.algos,
      plans: plans.list()
    }
  };
});
app.get('/api/risk', async () => commandService.execute('/risk'));

app.get('/api/journal', async (request) => {
  const query = request.query as { kind?: string; symbol?: string; limit?: string };
  const entries = await journal.list({
    kind: query.kind,
    symbol: query.symbol,
    limit: Math.max(1, Math.min(1000, Number(query.limit ?? 100) || 100))
  });
  return { at: Date.now(), count: entries.length, entries };
});

app.get('/api/trades', async (request) => {
  const query = request.query as { period?: string; symbol?: string; limit?: string };
  const period = parsePeriod(query.period);
  const now = Date.now();
  const symbol = query.symbol ? String(query.symbol).toUpperCase() : undefined;
  const entries = await journal.list({ kind: 'trade_closed', limit: 100_000 });
  const trades = tradeViews(entries, period, symbol, now);
  const limit = Math.max(1, Math.min(1000, Number(query.limit ?? 500) || 500));
  return {
    at: now,
    period,
    from: periodStart(period, now),
    to: now,
    count: trades.length,
    trades: trades.slice(-limit)
  };
});

app.get('/api/reports', async (request) => {
  const query = request.query as { period?: string; symbol?: string };
  const period = parsePeriod(query.period);
  const now = Date.now();
  const symbol = query.symbol ? String(query.symbol).toUpperCase() : undefined;
  const entries = await journal.list({ kind: 'trade_closed', limit: 100_000 });
  return {
    at: now,
    ...buildReport(entries, period, symbol, 4855, now)
  };
});

app.get('/api/logs', async (request) => {
  const query = request.query as { limit?: string; level?: string; q?: string; since?: string };
  const limit = Math.max(1, Math.min(2000, Number(query.limit ?? 300) || 300));
  const since = query.since !== undefined ? Number(query.since) : undefined;
  return {
    at: Date.now(),
    entries: recentLogs({
      limit,
      level: query.level,
      q: query.q,
      since: Number.isFinite(since) ? since : undefined
    })
  };
});

app.get('/api/orders', async () => {
  if (!privateClient) {
    return { at: Date.now(), ok: false, code: 'EXCHANGE_UNAVAILABLE', orders: [], plans: [], inactive: [] };
  }
  const [openSnapshot, stored] = await Promise.all([
    readOrdersCache(),
    Promise.resolve(plans.list())
  ]);
  const orders = (openSnapshot.orders as Array<Record<string, unknown>>).map((order) => ({
    orderId: Number(order.orderId ?? 0),
    symbol: String(order.symbol ?? ''),
    side: String(order.side ?? ''),
    type: String(order.type ?? ''),
    price: Number(order.price ?? 0),
    origQty: Number(order.origQty ?? 0),
    executedQty: Number(order.executedQty ?? 0),
    status: String(order.status ?? ''),
    time: Number(order.time ?? 0),
    reduceOnly: Boolean(order.reduceOnly),
    closePosition: Boolean(order.closePosition)
  })).filter((order) => order.symbol);
  const view = (plan: (typeof stored)[number]) => ({
    id: plan.id,
    symbol: plan.plan.symbol,
    side: plan.plan.side,
    entry: plan.plan.entry,
    qty: plan.plan.qty,
    riskPct: plan.plan.riskPct,
    tier: plan.plan.tier,
    horizonHours: plan.plan.horizonHours,
    status: plan.status,
    expiresAt: plan.expiresAt
  });
  return {
    at: Date.now(),
    asOf: openSnapshot.at || Date.now(),
    stale: openSnapshot.stale,
    ok: true,
    orders,
    plans: stored.filter((plan) => plan.status === 'NEW').map(view),
    inactive: stored.filter((plan) => plan.status === 'CANCELLED' || plan.status === 'EXPIRED').map(view)
  };
});

app.post('/api/alerts/ack-all', async () => {
  try {
    const [result] = await pool.execute('UPDATE alerts SET ack_at = ? WHERE ack_at IS NULL', [Date.now()]);
    return { ok: true, changed: Number((result as { affectedRows?: number }).affectedRows ?? 0) };
  } catch {
    return { ok: false, changed: 0, code: 'DB_UNAVAILABLE' };
  }
});

app.get('/api/analytics', async (request) => {
  const query = request.query as { class?: string; horizon?: string };
  const entries = await journal.list({ kind: 'trade_closed', limit: 100_000 });
  const trades = filterTrades(tradesFromJournal(entries), { class: query.class, horizon: query.horizon });
  return {
    at: Date.now(),
    trades: trades.length,
    metrics: computeMetrics(trades),
    byClass: groupMetrics(trades, (trade) => trade.class),
    byHorizon: groupMetrics(trades, (trade) => trade.horizon),
    byPlaybook: groupMetrics(trades, (trade) => trade.playbook)
  };
});

app.get('/api/calibration', async () => {
  const entries = await journal.list({ kind: 'trade_closed', limit: 100_000 });
  return { at: Date.now(), ...calibrate(tradesFromJournal(entries)) };
});

app.get('/api/export', async (request, reply) => {
  const query = request.query as { format?: string };
  // Export one richest record per plan; old minimal records and backfills must
  // not inflate trade counts in a CSV used for analysis.
  const entries = dedupeTradeClosedEntries(await journal.list({ limit: 100_000 }));
  if (query.format === 'json') {
    reply.header('content-disposition', 'attachment; filename="journal.json"');
    reply.type('application/json; charset=utf-8');
    return journal.exportJson(entries);
  }
  reply.header('content-disposition', 'attachment; filename="journal.csv"');
  reply.type('text/csv; charset=utf-8');
  return journal.exportCsv(entries);
});

app.get('/api/ops/monitor', async () => ({
  at: Date.now(),
  killSwitch: killSwitch.status(),
  monitor: monitor?.status() ?? null,
  states: monitor?.snapshot() ?? [],
  plans: plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER').length,
  rate: {
    prod: limiters.prod.status(),
    demo: limiters.demo.status()
  },
  stream: {
    ws: priceFeed?.status() ?? null
  }
}));

app.post('/api/ops/kill-switch', async (request, reply) => {
  const body = (request.body ?? {}) as { enabled?: unknown; confirm?: unknown; reason?: unknown };
  if (typeof body.enabled !== 'boolean') {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'enabled phải là boolean' };
  }
  const confirm = body.confirm === true;
  const result = body.enabled ? killSwitch.enable(confirm, String(body.reason ?? 'manual')) : killSwitch.disable(confirm);
  if (!result.ok) {
    reply.code(400);
    return { ok: false, code: result.code, reply: 'cần confirm=true' };
  }
  // C-01: kill switch blocks new entries only; the protection loop keeps running.
  if (config.monitorEnabled) monitor?.start();
  return { ok: true, status: killSwitch.status(), monitor: monitor?.status() ?? null };
});

app.post('/api/plan', async (request, reply) => {
  const body = (request.body ?? {}) as { symbol?: unknown; horizonHours?: unknown; side?: unknown };
  const symbol = cleanSymbol(body.symbol);
  const hours = Number(body.horizonHours ?? 8);
  const side = String(body.side ?? '').toLowerCase();
  if (!symbol || !Number.isFinite(hours) || hours <= 0 || hours > 48) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'symbol/horizonHours không hợp lệ' };
  }
  const suffix = side === 'long' || side === 'short' ? ` ${side}` : '';
  return commandService.execute(`/plan ${symbol} ${hours}${suffix}`);
});

app.post('/api/enter', async (request, reply) => {
  const body = (request.body ?? {}) as { planId?: unknown };
  const planId = cleanId(body.planId);
  if (!planId) { reply.code(400); return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu planId' }; }
  const result = await commandService.execute(`/enter ${planId}`);
  bustExchangeCache();
  return result;
});

app.post('/api/close', async (request, reply) => {
  const body = (request.body ?? {}) as { symbol?: unknown };
  const symbol = cleanSymbol(body.symbol);
  if (!symbol) { reply.code(400); return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu symbol' }; }
  const result = await commandService.execute(`/close ${symbol}`);
  bustExchangeCache();
  return result;
});

app.post('/api/ask', async (request, reply) => {
  const body = (request.body ?? {}) as { question?: unknown };
  if (typeof body.question !== 'string' || !body.question.trim()) {
    reply.code(400);
    return { ok: false, code: 'BAD_REQUEST', reply: 'thiếu question' };
  }
  return commandService.execute(`/ask ${body.question}`);
});

app.get('/api/stream', async (request, reply) => {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  const send = (event: string, data: unknown): void => {
    raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send('ready', {
    ts: Date.now(),
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    killSwitch: killSwitch.status(),
    scan: scanService.view(),
    tickMs: config.streamTickMs
  });
  const unsubscribe = streamHub.subscribe((event) => send(event.type, event.data));
  request.raw.on('close', () => {
    unsubscribe();
    raw.end();
  });
});

const publicDir = path.resolve(process.cwd(), 'public');
const indexFile = path.join(publicDir, 'index.html');

if (existsSync(indexFile)) {
  await app.register(fastifyStatic, {
    root: publicDir,
    wildcard: false,
    index: ['index.html']
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.type('text/html').send(createReadStream(indexFile));
  });
} else {
  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.code(503).send({
      error: 'ui_not_built',
      hint: 'Run: npm run build:web'
    });
  });
}

async function main(): Promise<void> {
  await runMigrations();
  // Restore open plans before the monitor starts, otherwise an exchange
  // position survives a restart with no plan controlling its SL/TP/time-stop.
  await plans.hydrate();
  // Clear stale SLTP warnings for symbols that no longer have a live plan.
  // The monitor keeps/acks warnings for symbols that are still open.
  await alerts.ackClosedSymbols(
    plans.list()
      .filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER')
      .map((plan) => plan.plan.symbol)
  );
  // Old warnings (orphan/filter/position history) are not actionable now.
  await alerts.ackOlderThan(Date.now() - 24 * 3_600_000);

  // A persisted 418 ban must block requests before any scanner/news/universe work.
  const [prodBan, demoBan] = await Promise.all([loadRateBan('prod'), loadRateBan('demo')]);
  const now = Date.now();
  if (prodBan > now) limiters.prod.setBan(prodBan);
  if (demoBan > now) limiters.demo.setBan(demoBan);
  if (prodBan > now || demoBan > now) {
    logger.warn('binance_ban_restored', {
      prod: prodBan > now ? new Date(prodBan).toISOString() : null,
      demo: demoBan > now ? new Date(demoBan).toISOString() : null
    });
  }

  await app.listen({ host: config.host, port: config.port });

  logger.info('server_started', {
    host: config.host,
    port: config.port,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    universeMode: config.universeMode,
    binanceKey: maskSecret(config.binance.apiKey)
  });

  await audit('server_start', {
    env: config.env,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    universeMode: config.universeMode
  });

  if (config.monitorEnabled) {
    monitor?.start();
    logger.info('monitor_started', { intervalMs: config.monitorIntervalMs });
  }

  streamHub.start();
  logger.info('stream_started', { tickMs: config.streamTickMs });

  priceFeed?.start(['BTCUSDT', 'ETHUSDT']);
  if (priceFeed) logger.info('price_feed_started', { status: priceFeed.status() });

  if (config.scan.enabled && config.scan.intervalMs > 0) scanService.start();

  if (config.isProd && !config.controlToken) {
    app.log.warn('CONTROL_TOKEN is empty; API is unprotected');
  }
}

const shutdown = async (signal: string): Promise<void> => {
  monitor?.stop();
  streamHub.stop();
  scanService.stop();
  priceFeed?.stop();
  clearInterval(newsTimer);
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await closeDb();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch((error: unknown) => {
  app.log.error(error);
  process.exit(1);
});
