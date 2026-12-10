import { createHash } from 'node:crypto';
import type { BinanceClient, ExchangeInfo, SymbolInfo, Ticker24h } from './binance.js';
import type { EnvName } from './config.js';
import type { SlowClock } from './slowClock.js';

export type ContractType = 'PERPETUAL' | 'TRADIFI_PERPETUAL';

export interface SymbolFilters {
  tickSize: number;
  stepSize: number;
  minQty: number;
  maxQty: number;
  minPrice: number;
  maxPrice: number;
  minNotional: number;
}

export interface SymbolMeta {
  symbol: string;
  contractType: ContractType;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  onboardDate: number;
  filters: SymbolFilters;
  filtersHash: string;
  maxLeverage: number | null;
}

export interface UniverseEntry extends SymbolMeta {
  qv24h: number;
  lastPrice: number;
  changePct: number;
}

export interface UniverseCounts {
  crypto: number;
  tradfi: number;
  total: number;
}

export interface UniverseSnapshot {
  env: EnvName;
  at: number;
  entries: UniverseEntry[];
  counts: UniverseCounts;
  universeHash: string;
}

export interface EnvDiff {
  missingInExec: string[];
  missingInData: string[];
  filterChanged: string[];
  contractTypeChanged: string[];
}

export interface UniverseFilterOptions {
  minQuoteVolume: number;
  minAgeDays: number;
  now?: number;
}

const num = (value: string | undefined): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function parseSymbolMeta(info: SymbolInfo): SymbolMeta {
  const find = (type: string) => info.filters.find((filter) => filter.filterType === type);
  const price = find('PRICE_FILTER');
  const lot = find('LOT_SIZE');
  const notional = find('MIN_NOTIONAL') ?? find('NOTIONAL');
  const filters: SymbolFilters = {
    tickSize: num(price?.tickSize),
    stepSize: num(lot?.stepSize),
    minQty: num(lot?.minQty),
    maxQty: num(lot?.maxQty),
    minPrice: num(price?.minPrice),
    maxPrice: num(price?.maxPrice),
    minNotional: num(notional?.notional ?? notional?.minNotional)
  };
  return {
    symbol: info.symbol,
    contractType: info.contractType as ContractType,
    status: info.status,
    baseAsset: info.baseAsset,
    quoteAsset: info.quoteAsset,
    onboardDate: info.onboardDate,
    filters,
    filtersHash: sha256(JSON.stringify(filters)),
    maxLeverage: null
  };
}

/** Missing tick/step/notional would produce silently invalid orders (e.g. step=0). */
export function hasValidFilters(filters: SymbolFilters): boolean {
  return filters.tickSize > 0 && filters.stepSize > 0 && filters.minNotional > 0;
}

export function filterUniverse(exchangeInfo: ExchangeInfo, tickers: Ticker24h[], options: UniverseFilterOptions): UniverseEntry[] {
  const now = options.now ?? Date.now();
  const minOnboard = now - options.minAgeDays * 86_400_000;
  const bySymbol = new Map(tickers.map((ticker) => [ticker.symbol, ticker]));
  const allowed: ContractType[] = ['PERPETUAL', 'TRADIFI_PERPETUAL'];

  return exchangeInfo.symbols
    .filter((info) => allowed.includes(info.contractType as ContractType))
    .filter((info) => info.status === 'TRADING' && info.quoteAsset === 'USDT')
    .filter((info) => info.onboardDate > 0 && info.onboardDate <= minOnboard)
    .map((info) => {
      const ticker = bySymbol.get(info.symbol);
      const qv24h = Number(ticker?.quoteVolume ?? 0);
      return { ...parseSymbolMeta(info), qv24h, lastPrice: Number(ticker?.lastPrice ?? 0), changePct: Number(ticker?.priceChangePercent ?? 0) };
    })
    .filter((entry) => entry.qv24h >= options.minQuoteVolume)
    .filter((entry) => hasValidFilters(entry.filters))
    .sort((a, b) => b.qv24h - a.qv24h);
}

export function universeHash(entries: UniverseEntry[]): string {
  const text = [...entries]
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map((entry) => `${entry.symbol}:${entry.contractType}:${entry.filtersHash}`)
    .join('|');
  return sha256(text);
}

export function countUniverse(entries: UniverseEntry[]): UniverseCounts {
  const tradfi = entries.filter((entry) => entry.contractType === 'TRADIFI_PERPETUAL').length;
  return { crypto: entries.length - tradfi, tradfi, total: entries.length };
}

export type SymbolPresence = 'both' | 'data_only' | 'exec_only';

/** Mark each symbol as present in data, exec, or both. */
export function classifyUniverse(data: UniverseEntry[], exec: UniverseEntry[]): Record<string, SymbolPresence> {
  const dataMap = new Set(data.map((entry) => entry.symbol));
  const execMap = new Set(exec.map((entry) => entry.symbol));
  const out: Record<string, SymbolPresence> = {};
  for (const symbol of dataMap) out[symbol] = execMap.has(symbol) ? 'both' : 'data_only';
  for (const symbol of execMap) if (!dataMap.has(symbol)) out[symbol] = 'exec_only';
  return out;
}

export function diffUniverses(data: UniverseEntry[], exec: UniverseEntry[]): EnvDiff {  const dataMap = new Map(data.map((entry) => [entry.symbol, entry]));
  const execMap = new Map(exec.map((entry) => [entry.symbol, entry]));
  const missingInExec: string[] = [];
  const missingInData: string[] = [];
  const filterChanged: string[] = [];
  const contractTypeChanged: string[] = [];

  for (const [symbol, entry] of dataMap) {
    const other = execMap.get(symbol);
    if (!other) { missingInExec.push(symbol); continue; }
    if (entry.filtersHash !== other.filtersHash) filterChanged.push(symbol);
    if (entry.contractType !== other.contractType) contractTypeChanged.push(symbol);
  }
  for (const symbol of execMap.keys()) {
    if (!dataMap.has(symbol)) missingInData.push(symbol);
  }

  return {
    missingInExec: missingInExec.sort(),
    missingInData: missingInData.sort(),
    filterChanged: filterChanged.sort(),
    contractTypeChanged: contractTypeChanged.sort()
  };
}

export interface UniverseServiceOptions {
  clients: Partial<Record<EnvName, BinanceClient>>;
  dataEnv: EnvName;
  execEnv: EnvName;
  ttlMs?: number;
  minQuoteVolume?: number;
  minAgeDays?: number;
  now?: () => number;
  slowClock?: SlowClock;
}

export class UniverseService {
  private readonly cache = new Map<EnvName, { at: number; snapshot: UniverseSnapshot }>();
  private readonly ttlMs: number;
  private readonly minQuoteVolume: number;
  private readonly minAgeDays: number;
  private readonly now: () => number;

  constructor(private readonly options: UniverseServiceOptions) {
    this.ttlMs = options.ttlMs ?? 900_000;
    this.minQuoteVolume = options.minQuoteVolume ?? 30_000_000;
    this.minAgeDays = options.minAgeDays ?? 30;
    this.now = options.now ?? Date.now;
  }

  async get(env: EnvName, force = false): Promise<UniverseSnapshot> {
    const cached = this.cache.get(env);
    if (!force && cached && this.now() - cached.at < this.ttlMs) return cached.snapshot;

    const client = this.options.clients[env];
    if (!client) throw new Error(`thiếu Binance client cho env=${env}`);
    const [exchangeInfo, tickers] = await Promise.all([client.getExchangeInfo(), client.getTicker24h()]);
    const entries = filterUniverse(exchangeInfo, tickers, {
      minQuoteVolume: this.minQuoteVolume,
      minAgeDays: this.minAgeDays,
      now: this.now()
    });
    const snapshot: UniverseSnapshot = {
      env,
      at: this.now(),
      entries,
      counts: countUniverse(entries),
      universeHash: universeHash(entries)
    };
    this.cache.set(env, { at: snapshot.at, snapshot });
    this.options.slowClock?.bump();
    return snapshot;
  }

  async getBoth(force = false): Promise<{ data: UniverseSnapshot; exec: UniverseSnapshot; diff: EnvDiff }> {
    const [data, exec] = await Promise.all([
      this.get(this.options.dataEnv, force),
      this.get(this.options.execEnv, force)
    ]);
    return { data, exec, diff: diffUniverses(data.entries, exec.entries) };
  }
}

export function isStale(snapshot: UniverseSnapshot, freshnessMs: number, now = Date.now()): boolean {
  return now - snapshot.at > freshnessMs;
}
