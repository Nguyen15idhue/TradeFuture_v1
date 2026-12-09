import { createHmac } from 'node:crypto';
import { baseUrl, config } from '../config.js';
import { fetchJson } from '../util/http.js';

export interface BalanceRow {
  asset: string;
  balance: string;
  availableBalance: string;
}

export interface PositionRow {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  leverage: string;
  marginType: string;
  liquidationPrice: string;
}

export interface AlgoRow {
  algoId: number;
  symbol: string;
  orderType: string;
  triggerPrice: string;
  quantity: string;
  algoStatus: string;
}

export interface PrivateClient {
  getBalance(): Promise<BalanceRow[]>;
  getPositions(): Promise<PositionRow[]>;
  getOpenAlgos(symbol?: string): Promise<AlgoRow[]>;
  getOpenOrders(symbol?: string): Promise<unknown[]>;
  cancelAlgo(symbol: string, algoId: number): Promise<unknown>;
  cancelOrder(symbol: string, orderId: number): Promise<unknown>;
  closePosition(symbol: string, amount: number): Promise<unknown>;
  closeSymbol(symbol: string): Promise<{ closed: boolean; cancelledAlgos: number }>;
}

export type QueryValue = string | number | boolean | undefined;

export function signQuery(secret: string, params: Record<string, QueryValue>, now = Date.now()): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  search.set('timestamp', String(now));
  search.set('recvWindow', '5000');
  const raw = search.toString();
  const signature = createHmac('sha256', secret).update(raw).digest('hex');
  return `${raw}&signature=${signature}`;
}

export interface PrivateClientOptions {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function createPrivateClient(options: PrivateClientOptions): PrivateClient {
  const root = options.baseUrl.replace(/\/+$/, '');
  const now = options.now ?? Date.now;
  const call = async <T>(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, QueryValue> = {}): Promise<T> => {
    const query = signQuery(options.apiSecret, params, now());
    return fetchJson<T>(`${root}${path}?${query}`, {
      method,
      headers: { 'X-MBX-APIKEY': options.apiKey },
      fetchImpl: options.fetchImpl
    });
  };

  const getOpenAlgos = (symbol?: string) => call<AlgoRow[]>('GET', '/fapi/v1/openAlgoOrders', { symbol });

  return {
    getBalance: () => call<BalanceRow[]>('GET', '/fapi/v2/balance'),
    getPositions: async () => (await call<PositionRow[]>('GET', '/fapi/v2/positionRisk')).filter((row) => Number(row.positionAmt) !== 0),
    getOpenAlgos,
    getOpenOrders: (symbol?: string) => call<unknown[]>('GET', '/fapi/v1/openOrders', { symbol }),
    cancelAlgo: (symbol: string, algoId: number) => call('DELETE', '/fapi/v1/algoOrder', { symbol, algoId }),
    cancelOrder: (symbol: string, orderId: number) => call('DELETE', '/fapi/v1/order', { symbol, orderId }),
    closePosition: (symbol: string, amount: number) =>
      call('POST', '/fapi/v1/order', {
        symbol,
        side: amount < 0 ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: Math.abs(amount),
        reduceOnly: 'true',
        newClientOrderId: `mc-close-${Date.now()}`
      }),
    closeSymbol: async (symbol: string) => {
      const algos = await getOpenAlgos(symbol);
      for (const algo of algos) await call('DELETE', '/fapi/v1/algoOrder', { symbol, algoId: algo.algoId });
      const positions = await call<PositionRow[]>('GET', '/fapi/v2/positionRisk', { symbol });
      const position = positions.find((row) => row.symbol === symbol && Number(row.positionAmt) !== 0);
      if (position) await call('POST', '/fapi/v1/order', {
        symbol,
        side: Number(position.positionAmt) < 0 ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: Math.abs(Number(position.positionAmt)),
        reduceOnly: 'true',
        newClientOrderId: `mc-close-${Date.now()}`
      });
      return { closed: Boolean(position), cancelledAlgos: algos.length };
    }
  };
}

export function privateClientFromEnv(): PrivateClient | null {
  const apiKey = config.binance.apiKey;
  const apiSecret = config.binance.apiSecret;
  if (!apiKey || !apiSecret) return null;
  return createPrivateClient({ baseUrl: baseUrl(config.execEnv), apiKey, apiSecret });
}
