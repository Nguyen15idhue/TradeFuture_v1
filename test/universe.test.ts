import test from 'node:test';
import assert from 'node:assert/strict';
import { countUniverse, classifyUniverse, diffUniverses, filterUniverse, isStale, parseSymbolMeta, universeHash } from '../src/universe.js';
import type { ExchangeInfo, Ticker24h } from '../src/binance.js';

const NOW = Date.parse('2026-12-09T00:00:00Z');
const OLD = NOW - 200 * 86_400_000;
const NEW = NOW - 5 * 86_400_000;

const info = (symbol: string, contractType: string, qv: number, onboard = OLD, status = 'TRADING'): ExchangeInfo => ({
  symbols: []
});

const exchange: ExchangeInfo = {
  symbols: [
    {
      symbol: 'BTCUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', onboardDate: OLD,
      filters: [
        { filterType: 'PRICE_FILTER', tickSize: '0.10', minPrice: '0.10', maxPrice: '1000000' },
        { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000' },
        { filterType: 'MIN_NOTIONAL', notional: '5' }
      ]
    },
    {
      symbol: 'ETHUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT', onboardDate: OLD,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'LOT_SIZE', stepSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }]
    },
    {
      symbol: 'INTCUSDT', contractType: 'TRADIFI_PERPETUAL', status: 'TRADING', baseAsset: 'INTC', quoteAsset: 'USDT', onboardDate: OLD,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'LOT_SIZE', stepSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }]
    },
    {
      symbol: 'NEWUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'NEW', quoteAsset: 'USDT', onboardDate: NEW,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }]
    },
    {
      symbol: 'BZUSDT', contractType: 'TRADIFI_PERPETUAL', status: 'BREAK', baseAsset: 'BZ', quoteAsset: 'USDT', onboardDate: OLD,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }]
    }
  ]
};

const tickers: Ticker24h[] = [
  { symbol: 'BTCUSDT', lastPrice: '48000', priceChangePercent: '1', quoteVolume: '900000000', highPrice: '1', lowPrice: '1' },
  { symbol: 'ETHUSDT', lastPrice: '1400', priceChangePercent: '1', quoteVolume: '10000000', highPrice: '1', lowPrice: '1' },
  { symbol: 'INTCUSDT', lastPrice: '54', priceChangePercent: '-5', quoteVolume: '50000000', highPrice: '1', lowPrice: '1' },
  { symbol: 'NEWUSDT', lastPrice: '1', priceChangePercent: '1', quoteVolume: '80000000', highPrice: '1', lowPrice: '1' },
  { symbol: 'BZUSDT', lastPrice: '70', priceChangePercent: '1', quoteVolume: '90000000', highPrice: '1', lowPrice: '1' }
];

test('filterUniverse keeps only liquid, old, USDT perps', () => {
  const entries = filterUniverse(exchange, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  assert.deepEqual(entries.map((entry) => entry.symbol), ['BTCUSDT', 'INTCUSDT']);
  assert.equal(entries[1]?.contractType, 'TRADIFI_PERPETUAL');
});

test('parseSymbolMeta extracts filters and a stable hash', () => {
  const meta = parseSymbolMeta(exchange.symbols[0]!);
  assert.equal(meta.filters.tickSize, 0.1);
  assert.equal(meta.filters.stepSize, 0.001);
  assert.equal(meta.filters.minNotional, 5);
  assert.equal(meta.filtersHash.length, 64);
});

test('filterUniverse drops symbols with malformed filters', () => {
  const broken = {
    symbols: [{ ...exchange.symbols[0]!, symbol: 'BADUSDT', filters: [{ filterType: 'PRICE_FILTER' }] }]
  };
  const entries = filterUniverse(broken, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  assert.deepEqual(entries, []);
});

test('parseSymbolMeta reads NOTIONAL filter as minNotional', () => {
  const info = {
    ...exchange.symbols[0]!,
    filters: [{ filterType: 'NOTIONAL', minNotional: '7' }]
  };
  assert.equal(parseSymbolMeta(info).filters.minNotional, 7);
});

test('isStale uses the universe TTL, not the 60s price freshness', () => {
  const snapshot = {
    env: 'demo' as const, at: NOW, entries: [], counts: { crypto: 0, tradfi: 0, total: 0 }, universeHash: ''
  };
  assert.equal(isStale(snapshot, 900_000, NOW + 600_000), false);
  assert.equal(isStale(snapshot, 900_000, NOW + 901_000), true);
});

test('countUniverse separates crypto and tradfi', () => {
  const entries = filterUniverse(exchange, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  assert.deepEqual(countUniverse(entries), { crypto: 1, tradfi: 1, total: 2 });
});

test('diffUniverses reports missing and changed symbols', () => {
  const data = filterUniverse(exchange, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  const exec = data.map((entry) => ({ ...entry, filtersHash: entry.symbol === 'BTCUSDT' ? 'changed' : entry.filtersHash }));
  const diff = diffUniverses(data, exec);
  assert.deepEqual(diff.filterChanged, ['BTCUSDT']);
  assert.deepEqual(diff.missingInExec, []);
  assert.deepEqual(diff.missingInData, []);
});

test('universeHash is order-independent', () => {
  const entries = filterUniverse(exchange, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  assert.equal(universeHash(entries), universeHash([...entries].reverse()));
});

test('classifyUniverse marks data-only and exec-only symbols', () => {
  const data = filterUniverse(exchange, tickers, { minQuoteVolume: 30_000_000, minAgeDays: 30, now: NOW });
  const exec = data.filter((entry) => entry.symbol !== 'INTCUSDT').concat([{ ...data[0]!, symbol: 'ONLYEXEC' }]);
  const map = classifyUniverse(data, exec);
  assert.equal(map.INTCUSDT, 'data_only');
  assert.equal(map.ONLYEXEC, 'exec_only');
  assert.equal(map.BTCUSDT, 'both');
});
