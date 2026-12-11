import { baseUrl, type EnvName } from './config.js';
import { CircuitBreaker, fetchJson } from './util/http.js';
import type { BinanceLimiter, LimiterPriority } from './util/binanceLimiter.js';

export interface SymbolFilter {
  filterType: string;
  tickSize?: string;
  stepSize?: string;
  minQty?: string;
  maxQty?: string;
  minPrice?: string;
  maxPrice?: string;
  notional?: string;
  // Binance uses `notional` on MIN_NOTIONAL and `minNotional` on NOTIONAL.
  minNotional?: string;
}

export interface SymbolInfo {
  symbol: string;
  contractType: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  onboardDate: number;
  filters: SymbolFilter[];
}

export interface ExchangeInfo {
  symbols: SymbolInfo[];
}

export interface Ticker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
  highPrice: string;
  lowPrice: string;
}

export interface BookTicker {
  symbol: string;
  bidPrice: string;
  bidQty: string;
  askPrice: string;
  askQty: string;
}

export interface PremiumIndex {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
  time: number;
}

export interface DepthLevel {
  0: string;
  1: string;
}

export interface Depth {
  lastUpdateId: number;
  /** Event time from Binance (ms); used as the depth freshness timestamp. */
  E?: number;
  /** Transaction time from Binance (ms). */
  T?: number;
  bids: Array<[string, string]>;
  asks: Array<[string, string]>;
}

export interface FundingRow {
  symbol: string;
  fundingRate: string;
  fundingTime: number;
  markPrice: string;
}

export interface OiRow {
  symbol: string;
  sumOpenInterest: string;
  sumOpenInterestValue: string;
  timestamp: number;
}

export interface LsRow {
  symbol: string;
  longAccount: string;
  shortAccount: string;
  longShortRatio: string;
  timestamp: number;
}

export interface AggTrade {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

export interface BinanceClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Shared weight-aware limiter for every public REST call. */
  limiter?: BinanceLimiter;
}

/** Binance USD-M request weights; conservative where the docs vary by market. */
export function endpointWeight(path: string, query: Record<string, string | number | undefined> = {}): number {
  const hasSymbol = query.symbol !== undefined && query.symbol !== '';
  switch (path) {
    case '/fapi/v1/exchangeInfo':
    case '/fapi/v1/time':
      return 1;
    case '/fapi/v1/ticker/24hr':
      return hasSymbol ? 1 : 40;
    case '/fapi/v1/ticker/bookTicker':
      return hasSymbol ? 2 : 5;
    case '/fapi/v1/klines': {
      const limit = Number(query.limit ?? 500);
      return limit <= 100 ? 1 : limit <= 500 ? 2 : limit <= 1000 ? 5 : 10;
    }
    case '/fapi/v1/depth': {
      const limit = Number(query.limit ?? 50);
      return limit <= 50 ? 2 : limit <= 100 ? 5 : limit <= 500 ? 10 : 20;
    }
    case '/fapi/v1/premiumIndex':
      return hasSymbol ? 1 : 10;
    case '/fapi/v1/fundingRate':
    case '/futures/data/openInterestHist':
    case '/futures/data/globalLongShortAccountRatio':
    case '/futures/data/topLongShortAccountRatio':
      return 1;
    case '/fapi/v1/aggTrades':
      return 20;
    default:
      return 5;
  }
}

const qs = (query: Record<string, string | number | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
};

export function createBinanceClient(options: BinanceClientOptions = {}) {
  const root = (options.baseUrl ?? baseUrl('prod')).replace(/\/+$/, '');
  const breaker = new CircuitBreaker();
  const get = async <T>(
    path: string,
    query: Record<string, string | number | undefined> = {},
    priority: LimiterPriority = 'normal'
  ): Promise<T> => {
    if (options.limiter) await options.limiter.acquire(endpointWeight(path, query), priority);
    return fetchJson<T>(`${root}${path}${qs(query)}`, {
      fetchImpl: options.fetchImpl,
      breaker,
      limiter: options.limiter
    });
  };

  return {
    baseUrl: root,
    getExchangeInfo: () => get<ExchangeInfo>('/fapi/v1/exchangeInfo'),
    getTicker24h: () => get<Ticker24h[]>('/fapi/v1/ticker/24hr'),
    getBookTicker: (symbol?: string) => get<BookTicker | BookTicker[]>('/fapi/v1/ticker/bookTicker', { symbol }),
    getPremiumIndex: (symbol?: string) => get<PremiumIndex | PremiumIndex[]>('/fapi/v1/premiumIndex', { symbol }),
    getKlines: (
      symbol: string,
      interval: string,
      params: { startTime?: number; endTime?: number; limit?: number; priority?: LimiterPriority } = {}
    ) => {
      const { priority = 'normal', startTime, endTime, limit } = params;
      return get<Array<Array<string | number>>>('/fapi/v1/klines', { symbol, interval, startTime, endTime, limit }, priority);
    },
    getDepth: (symbol: string, limit = 50) => get<Depth>('/fapi/v1/depth', { symbol, limit }),
    getFundingRate: (symbol: string, limit = 10) => get<FundingRow[]>('/fapi/v1/fundingRate', { symbol, limit }),
    getOpenInterestHist: (symbol: string, period = '5m', limit = 30) =>
      get<OiRow[]>('/futures/data/openInterestHist', { symbol, period, limit }),
    getLongShortRatio: (symbol: string, period = '5m', limit = 30) =>
      get<LsRow[]>('/futures/data/globalLongShortAccountRatio', { symbol, period, limit }),
    getTopTraderRatio: (symbol: string, period = '5m', limit = 30) =>
      get<LsRow[]>('/futures/data/topLongShortAccountRatio', { symbol, period, limit }),
    getAggTrades: (symbol: string, limit = 500) => get<AggTrade[]>('/fapi/v1/aggTrades', { symbol, limit }),
    getServerTime: () => get<{ serverTime: number }>('/fapi/v1/time')
  };
}

export type BinanceClient = ReturnType<typeof createBinanceClient>;

export function clientFor(env: EnvName, options: Omit<BinanceClientOptions, 'baseUrl'> = {}): BinanceClient {
  return createBinanceClient({ ...options, baseUrl: baseUrl(env) });
}
