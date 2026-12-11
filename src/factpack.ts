import { createHash } from 'node:crypto';
import type { BinanceClient, BookTicker, Depth } from './binance.js';
import { closedBars, parseKline, type Bar } from './collectors/klines.js';
import { adx, atr, donchian, ema, last, rsi, vwapSession } from './features/indicators.js';
import { distanceAtr, higherLows, rangeInfo, swingHighLow, type RangeInfo } from './features/structure.js';
import { absorption, cvd, deltaSlope, flowDivergence, takerRatio } from './features/flow.js';
import type { CorrelationSnapshot } from './features/correlation.js';
import { CorrelationService } from './features/correlation.js';
import { summarizeDepth, type DepthSummary } from './collectors/depth.js';
import { collectDerivatives, fundingBias, type DerivativesSnapshot } from './collectors/derivatives.js';
import { SessionCalendar, type SessionInfo } from './sessions.js';
import type { NewsItem, NewsSource, NewsStatus } from './collectors/news.js';
import type { EnvName } from './config.js';
import type { UniverseService } from './universe.js';
import { checkQuality } from './quality.js';
import type { SlowClock } from './slowClock.js';
import type { BreadthSnapshot } from './breadth.js';
import type { Journal } from './journal.js';
import { logger } from './util/logger.js';

export const FACT_PACK_SCHEMA = 1;

export interface FactPackStructure {
  ema20_1h: number | null;
  ema50_1h: number | null;
  ema200_1h: number | null;
  ema20_4h: number | null;
  ema50_4h: number | null;
  ema200_4h: number | null;
  atr1h: number | null;
  atr1hPct: number | null;
  atr4h: number | null;
  atr4hPct: number | null;
  adx1h: number | null;
  donchian20High: number | null;
  donchian20Low: number | null;
  donchian55High: number | null;
  donchian55Low: number | null;
  range20: RangeInfo | null;
  range55: RangeInfo | null;
  swing6: { high: number; low: number } | null;
  swing20: { high: number; low: number } | null;
  rsi15: number | null;
  higherLows: number;
  distEma4hAtr: number | null;
  vwapSession: number | null;
}

export interface FactPackFlow {
  taker1: number | null;
  taker3: number | null;
  taker15: number | null;
  cvd: number;
  deltaSlope: number;
  absorption: boolean;
  divergence: 'bullish' | 'bearish' | null;
}

export interface FactPack {
  schemaVersion: number;
  dataEnv: EnvName;
  execEnv: EnvName;
  source: 'binance';
  symbol: string;
  class: 'crypto' | 'tradfi';
  ts: number;
  price: { last: number; mark: number | null; bid: number; ask: number; spreadPct: number };
  structure: FactPackStructure;
  flow: FactPackFlow;
  derivatives: DerivativesSnapshot;
  liquidity: DepthSummary | null;
  context: {
    btcChg1h: number;
    btcChg4h: number;
    ethChg1h: number;
    ethChg4h: number;
    beta: number | null;
    session: SessionInfo;
    newsRisk: boolean;
    news: NewsItem[];
    newsStatus: NewsStatus;
    btcReclaim: boolean;
    market: {
      btcLast: number | null;
      ethLast: number | null;
      btcChg1h: number;
      btcChg4h: number;
      ethChg1h: number;
      ethChg4h: number;
      beta: number | null;
      breadth: BreadthSnapshot | null;
      btcEma20_4h?: number | null;
      btcAboveEma20_4h?: boolean;
    };
    recentJournal: Array<{ kind: string; ts: number; payload: Record<string, unknown> }>;
    /** A-02: freshness timestamp for each source (ms). */
    asOf: { price: number; depth: number | null; funding: number | null; oi: number | null };
  };
  contract: { tickSize: number; stepSize: number; minQty?: number; maxQty?: number | null; minNotional: number; maxLeverage: number | null } | null;
  hash: string;
  valid: boolean;
  missing: string[];
}

export interface FactPackInput {
  symbol: string;
  class: 'crypto' | 'tradfi';
  dataEnv: EnvName;
  execEnv: EnvName;
  now: number;
  bars: { m15: Bar[]; h1: Bar[]; h4: Bar[]; d1: Bar[] };
  book: { bid: number; ask: number };
  derivatives: DerivativesSnapshot;
  depth: Depth | null;
  correlation: CorrelationSnapshot;
  session: SessionInfo;
  contract: FactPack['contract'];
  newsRisk: boolean;
  news?: NewsItem[];
  newsStatus?: NewsStatus;
  cvd: number;
  /** A-02: per-source timestamps; defaults to the collector timestamps below. */
  asOf?: { price?: number; depth?: number | null; funding?: number | null; oi?: number | null };
  serverSkewMs?: number;
  breadth?: BreadthSnapshot | null;
  recentJournal?: Array<{ kind: string; ts: number; payload: Record<string, unknown> }>;
}

const stable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((out, key) => {
        out[key] = stable((value as Record<string, unknown>)[key]);
        return out;
      }, {});
  }
  return value;
};

export function hashFactPack(pack: Omit<FactPack, 'hash' | 'valid' | 'missing'>): string {
  return createHash('sha256').update(JSON.stringify(stable(pack))).digest('hex');
}

export function validateFactPack(pack: FactPack): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  const require = (path: string, value: unknown): void => {
    if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) missing.push(path);
  };
  const positive = (path: string, value: number | null): void => {
    require(path, value);
    if (value !== null && Number.isFinite(value) && value <= 0) missing.push(path);
  };
  // A malformed book ticker can parse to 0/NaN; a zero price must never be a valid pack.
  positive('price.last', pack.price.last);
  positive('price.bid', pack.price.bid);
  positive('price.ask', pack.price.ask);
  if (pack.price.ask < pack.price.bid) missing.push('price.spread');
  require('structure.ema20_1h', pack.structure.ema20_1h);
  require('structure.ema200_1h', pack.structure.ema200_1h);
  require('structure.donchian55High', pack.structure.donchian55High);
  require('structure.atr1h', pack.structure.atr1h);
  require('flow.taker3', pack.flow.taker3);
  require('liquidity', pack.liquidity);
  require('context.session', pack.context.session);
  require('derivatives.funding', pack.derivatives.funding);
  require('derivatives.oi', pack.derivatives.oi);
  require('contract', pack.contract);
  return { valid: missing.length === 0, missing };
}

export function buildFactPack(input: FactPackInput): FactPack {
  const { bars, now, symbol } = input;
  const h1 = bars.h1;
  const h4 = bars.h4;
  const closes1 = h1.map((bar) => bar.c);
  const closes4 = h4.map((bar) => bar.c);
  const price = (input.book.bid + input.book.ask) / 2;

  const ema20_1h = last(ema(closes1, 20));
  const ema50_1h = last(ema(closes1, 50));
  const ema200_1h = last(ema(closes1, 200));
  const ema20_4h = last(ema(closes4, 20));
  const ema50_4h = last(ema(closes4, 50));
  const ema200_4h = last(ema(closes4, 200));
  const atr1h = last(atr(h1, 14));
  const atr4h = last(atr(h4, 14));
  const adx1h = last(adx(h1, 14));
  const d20 = donchian(h1, 20);
  const d55 = donchian(h1, 55);
  const range20 = rangeInfo(h1, 20);
  const range55 = rangeInfo(h1, 55);
  const swing6 = swingHighLow(h1, 6);
  const swing20 = swingHighLow(h1, 20);
  const rsi15 = last(rsi(bars.m15.map((bar) => bar.c), 14));
  const higherLowsCount = higherLows(bars.m15, 12);

  const spreadPct = price > 0 ? ((input.book.ask - input.book.bid) / price) * 100 : 100;
  const liquidity = input.depth ? summarizeDepth(symbol, input.depth, {}, now) : null;
  const deltaSeries = bars.m15.slice(-15).map((bar) => bar.takerBuyQuote - (bar.qv - bar.takerBuyQuote));

  // A-02: every source carries its own timestamp; price is the book snapshot we just read.
  const pickTs = (explicit: number | null | undefined, fallback: number | null): number | null =>
    explicit !== undefined ? explicit : fallback;
  const asOf = {
    price: input.asOf?.price ?? now,
    depth: pickTs(input.asOf?.depth, input.depth ? (input.depth.E ?? input.depth.T ?? null) : null),
    funding: pickTs(input.asOf?.funding, input.derivatives.funding?.ts ?? null),
    oi: pickTs(input.asOf?.oi, input.derivatives.oi?.ts ?? null)
  };

  // A-01: "unknown" news is a risk, not an all-clear.
  const newsStatus: NewsStatus = input.newsStatus ?? (input.newsRisk ? 'unknown' : 'ok');
  const newsRisk = input.newsRisk || newsStatus !== 'ok';
  const news = input.news ?? [];

  const base = {
    schemaVersion: FACT_PACK_SCHEMA,
    dataEnv: input.dataEnv,
    execEnv: input.execEnv,
    source: 'binance' as const,
    symbol,
    class: input.class,
    ts: now,
    price: {
      last: price,
      mark: input.derivatives.funding?.markPrice ?? null,
      bid: input.book.bid,
      ask: input.book.ask,
      spreadPct
    },
    structure: {
      ema20_1h,
      ema50_1h,
      ema200_1h,
      ema20_4h,
      ema50_4h,
      ema200_4h,
      atr1h,
      atr1hPct: atr1h !== null && price > 0 ? (atr1h / price) * 100 : null,
      atr4h,
      atr4hPct: atr4h !== null && price > 0 ? (atr4h / price) * 100 : null,
      adx1h,
      donchian20High: last(d20.upper),
      donchian20Low: last(d20.lower),
      donchian55High: last(d55.upper),
      donchian55Low: last(d55.lower),
      range20,
      range55,
      swing6,
      swing20,
      rsi15,
      higherLows: higherLowsCount,
      distEma4hAtr: distanceAtr(price, ema20_4h, atr4h),
      vwapSession: vwapSession(h1, now)
    },
    flow: {
      taker1: takerRatio(bars.m15, 1),
      taker3: takerRatio(bars.m15, 3),
      taker15: takerRatio(bars.m15, 15),
      cvd: input.cvd,
      deltaSlope: deltaSlope(deltaSeries),
      absorption: absorption(bars.m15),
      divergence: flowDivergence(bars.m15, 15)
    },
    derivatives: {
      ...input.derivatives,
      fundingBias: fundingBias(input.derivatives.funding?.fundingRate ?? 0)
    },
    liquidity,
    context: {
      btcChg1h: input.correlation.btcChg1h,
      btcChg4h: input.correlation.btcChg4h,
      ethChg1h: input.correlation.ethChg1h,
      ethChg4h: input.correlation.ethChg4h,
      beta: input.correlation.beta,
      session: input.session,
      newsRisk,
      news,
      newsStatus,
      btcReclaim: input.correlation.btcReclaim ?? false,
      market: {
        btcLast: input.correlation.btcLast ?? null,
        ethLast: input.correlation.ethLast ?? null,
        btcChg1h: input.correlation.btcChg1h,
        btcChg4h: input.correlation.btcChg4h,
        ethChg1h: input.correlation.ethChg1h,
        ethChg4h: input.correlation.ethChg4h,
        beta: input.correlation.beta,
        breadth: input.breadth ?? null,
        btcEma20_4h: input.correlation.btcEma20_4h ?? null,
        btcAboveEma20_4h: input.correlation.btcAboveEma20_4h ?? false
      },
      recentJournal: input.recentJournal ?? [],
      asOf
    },
    contract: input.contract
  };

  const hash = hashFactPack(base);
  const pack: FactPack = { ...base, hash, valid: true, missing: [] };
  const check = validateFactPack(pack);
  // A-02: freshness is part of validity, not a display-only badge.
  const quality = checkQuality({
    symbol,
    priceTs: asOf.price,
    now,
    hasDepth: Boolean(input.depth),
    depthTs: asOf.depth ?? undefined,
    hasFunding: Boolean(input.derivatives.funding),
    fundingTs: asOf.funding ?? undefined,
    hasOi: Boolean(input.derivatives.oi),
    oiTs: asOf.oi ?? undefined,
    serverSkewMs: input.serverSkewMs
  });
  pack.valid = check.valid && quality.ok;
  pack.missing = [...check.missing, ...quality.flags];
  return pack;
}

const pick = <T>(value: T | T[]): T | null => (Array.isArray(value) ? value[0] ?? null : value);

export interface FactPackServiceOptions {
  client: BinanceClient;
  dataEnv: EnvName;
  execEnv: EnvName;
  universe: UniverseService;
  correlation?: CorrelationService;
  calendar?: SessionCalendar;
  news?: NewsSource;
  ttlMs?: number;
  maxAgeMs?: number;
  now?: () => number;
  /** A-02: override the measured clock skew (ms); useful in tests. */
  serverSkewMs?: number;
  /** F-03: bump when a fresh slow fact pack is built. */
  slowClock?: SlowClock;
  /** B-04: last scan breadth for the MARKET block. */
  breadth?: () => BreadthSnapshot | null;
  /** B-04: recent journal entries for the INSTRUMENT block. */
  journal?: Pick<Journal, 'list'>;
}

export class FactPackService {
  private readonly cache = new Map<string, { at: number; pack: FactPack }>();
  private readonly correlation: CorrelationService;
  private readonly calendar: SessionCalendar;
  private readonly ttlMs: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;

  constructor(private readonly options: FactPackServiceOptions) {
    this.correlation = options.correlation ?? new CorrelationService(options.client);
    this.calendar = options.calendar ?? new SessionCalendar();
    this.ttlMs = options.ttlMs ?? 15_000;
    this.maxAgeMs = options.maxAgeMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  async build(symbol: string): Promise<FactPack> {
    const key = `${this.options.execEnv}:${symbol}`;
    const cached = this.cache.get(key);
    const now = this.now();
    if (cached && now - cached.at < this.ttlMs) return cached.pack;
    if (cached && now - cached.at > this.maxAgeMs) this.cache.delete(key);

    const [snapshot, k15, k1, k4, k1d, bookRaw, depth, derivatives, aggTrades, correlation, serverTime] = await Promise.all([
      this.options.universe.get(this.options.execEnv),
      this.options.client.getKlines(symbol, '15m', { limit: 200 }),
      // EMA200 needs 200 *closed* bars; the forming candle is dropped below.
      this.options.client.getKlines(symbol, '1h', { limit: 220 }),
      this.options.client.getKlines(symbol, '4h', { limit: 220 }),
      this.options.client.getKlines(symbol, '1d', { limit: 200 }),
      this.options.client.getBookTicker(symbol),
      this.options.client.getDepth(symbol, 50),
      collectDerivatives(this.options.client, symbol),
      this.options.client.getAggTrades(symbol, 500),
      this.correlation.get(symbol),
      // A-02: clock skew is measured against the exchange, not assumed to be zero.
      // Measure around this call only: using a timestamp taken after every other
      // source has finished adds their latency and invents a fake clock_skew.
      typeof this.options.client.getServerTime === 'function'
        ? (async () => {
            const start = this.now();
            try {
              const value = await this.options.client.getServerTime();
              return { value, start, end: this.now() };
            } catch {
              return null;
            }
          })()
        : Promise.resolve(null)
    ]);

    // Sources are fetched in parallel; their exchange timestamps are generated
    // before the responses arrive. Using the pre-fetch `now` here makes fresh
    // depth/funding look like "future" data and invents a fake clock skew.
    const builtAt = this.now();
    const meta = snapshot.entries.find((entry) => entry.symbol === symbol) ?? null;
    const book = pick(bookRaw as BookTicker | BookTicker[]);
    if (!book) throw new Error(`không có book ticker cho ${symbol}`);
    const toBars = (rows: Array<Array<string | number>>) => closedBars(rows.map(parseKline), builtAt);
    const serverSkewMs = this.options.serverSkewMs
      ?? (serverTime
        ? ((serverTime.start + serverTime.end) / 2) - Number(serverTime.value.serverTime)
        : undefined);
    const newsStatus: NewsStatus = this.options.news?.status?.() ?? 'unknown';
    const newsRisk = this.options.news ? this.options.news.isRisk(builtAt) : true;
    const newsItems = this.options.news?.snapshot?.() ?? [];
    const recentJournal = this.options.journal
      ? (await this.options.journal.list({ symbol, limit: 5 }).catch(() => []))
          .map((entry) => ({ kind: entry.kind, ts: entry.ts, payload: entry.payload }))
      : [];

    const pack = buildFactPack({
      symbol,
      class: meta?.contractType === 'TRADIFI_PERPETUAL' ? 'tradfi' : 'crypto',
      dataEnv: this.options.dataEnv,
      execEnv: this.options.execEnv,
      now: builtAt,
      bars: { m15: toBars(k15), h1: toBars(k1), h4: toBars(k4), d1: toBars(k1d) },
      book: { bid: Number(book.bidPrice), ask: Number(book.askPrice) },
      derivatives,
      depth: depth as Depth,
      correlation,
      session: this.calendar.at(builtAt),
      contract: meta
        ? {
            tickSize: meta.filters.tickSize,
            stepSize: meta.filters.stepSize,
            minQty: meta.filters.minQty,
            maxQty: meta.filters.maxQty,
            minNotional: meta.filters.minNotional,
            maxLeverage: meta.maxLeverage
          }
        : null,
      newsRisk,
      news: newsItems,
      newsStatus,
      cvd: cvd(aggTrades),
      serverSkewMs,
      breadth: this.options.breadth?.() ?? null,
      recentJournal,
      // A-02: /futures/data/openInterestHist timestamps a 5m bucket, not the moment
      // the snapshot was taken. The bucket boundary is routinely 1-5 minutes old,
      // so using it as freshness would mark ~80% of fresh packs as stale_oi.
      // The OI response was fetched in this batch, so its asOf is the fetch time.
      asOf: { oi: builtAt }
    });

    this.cache.set(key, { at: builtAt, pack });
    this.options.slowClock?.bump();
    logger.info('fact_pack_built', {
      symbol, dataEnv: pack.dataEnv, execEnv: pack.execEnv,
      factPackId: pack.hash, schemaVersion: pack.schemaVersion, valid: pack.valid, missing: pack.missing
    });
    return pack;
  }
}
