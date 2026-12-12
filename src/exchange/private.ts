import { createHmac, randomUUID } from 'node:crypto';
import { baseUrl, config } from '../config.js';
import { BinanceApiError, fetchJson } from '../util/http.js';
import type { BinanceLimiter } from '../util/binanceLimiter.js';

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
  clientAlgoId?: string;
  closePosition?: boolean;
  createTime?: number;
  updateTime?: number;
  triggerTime?: number;
  actualOrderId?: string;
  actualQty?: string;
}

/** A fill from `/fapi/v1/userTrades`; realizedPnl/commission are USDT for USDT-M. */
export interface UserTradeRow {
  id: number;
  orderId: number;
  symbol: string;
  side: string;
  price: string;
  qty: string;
  quoteQty: string;
  realizedPnl: string;
  commission: string;
  commissionAsset: string;
  time: number;
  maker: boolean;
}

/** An income row from `/fapi/v1/income` (funding, commission, realized PnL). */
export interface IncomeRow {
  symbol: string;
  incomeType: string;
  income: string;
  asset: string;
  time: number;
  info: string;
  tranId: number;
  tradeId: string;
}

export interface OrderRequest {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET';
  quantity: number;
  price?: number;
  timeInForce?: 'GTC';
  reduceOnly?: boolean;
  newClientOrderId?: string;
  newOrderRespType?: 'RESULT' | 'ACK';
}

export interface AlgoRequest {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET';
  triggerPrice: number;
  quantity?: number;
  closePosition?: boolean;
  clientAlgoId?: string;
}

export interface OrderRow {
  orderId: number;
  symbol: string;
  status: string;
  executedQty: string;
  avgPrice: string;
  origQty: string;
  side: string;
  type: string;
  clientOrderId?: string;
}

export interface PrivateCallOptions {
  /** Per-request timeout. The default is 15s. */
  timeoutMs?: number;
  /** Retries after the first attempt (GET defaults to 1). */
  retries?: number;
}

export interface PrivateClient {
  getBalance(): Promise<BalanceRow[]>;
  getPositions(): Promise<PositionRow[]>;
  getOpenAlgos(symbol?: string, options?: PrivateCallOptions): Promise<AlgoRow[]>;
  getOpenOrders(symbol?: string): Promise<unknown[]>;
  getOrder(symbol: string, orderId: number): Promise<OrderRow>;
  setLeverage(symbol: string, leverage: number): Promise<unknown>;
  setMarginType(symbol: string, marginType: 'ISOLATED' | 'CROSSED'): Promise<unknown>;
  placeOrder(request: OrderRequest): Promise<OrderRow>;
  placeAlgoOrder(request: AlgoRequest): Promise<AlgoRow>;
  cancelAlgo(symbol: string, algoId: number): Promise<unknown>;
  cancelOrder(symbol: string, orderId: number): Promise<unknown>;
  closePosition(symbol: string, amount: number): Promise<unknown>;
  closePartial(symbol: string, amount: number): Promise<unknown>;
  closeSymbol(symbol: string): Promise<{ closed: boolean; cancelledAlgos: number; remainingAlgos: number }>;
  getUserTrades(symbol: string, options?: { startTime?: number; limit?: number }): Promise<UserTradeRow[]>;
  getIncome(symbol: string, options?: { startTime?: number; incomeType?: string; limit?: number }): Promise<IncomeRow[]>;
}

export type QueryValue = string | number | boolean | undefined;

export function signQuery(secret: string, params: Record<string, QueryValue>, now = Date.now()): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  search.set('timestamp', String(now));
  // A VPS behind NAT/queueing can delay a signed request; 5s was too tight and
  // produced -1021 during monitor bursts. Binance allows up to 60s.
  search.set('recvWindow', '15000');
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
  limiter?: BinanceLimiter;
}

const privateWeight = (method: string, path: string, params: Record<string, QueryValue>): number => {
  switch (path) {
    case '/fapi/v2/positionRisk':
    case '/fapi/v2/balance':
      return 5;
    case '/fapi/v1/openOrders':
      return params.symbol ? 1 : 40;
    case '/fapi/v1/openAlgoOrders':
      return 1;
    case '/fapi/v1/userTrades':
      return 5;
    case '/fapi/v1/income':
      return 30;
    default:
      return 1;
  }
};

export function createPrivateClient(options: PrivateClientOptions): PrivateClient {
  const root = options.baseUrl.replace(/\/+$/, '');
  const now = options.now ?? Date.now;
  const call = async <T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Record<string, QueryValue> = {},
    callOptions: PrivateCallOptions = {}
  ): Promise<T> => {
    // Signed URLs embed a timestamp. Retrying the same URL after a timeout can
    // fall outside recvWindow (-1021), so GET gets one retry with a fresh
    // signature. Writes are never retried: a duplicate order is worse.
    const attempts = method === 'GET' ? (callOptions.retries ?? 1) + 1 : 1;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (options.limiter) {
        await options.limiter.acquire(privateWeight(method, path, params), method === 'GET' ? 'normal' : 'high');
      }
      const query = signQuery(options.apiSecret, params, now());
      try {
        return await fetchJson<T>(`${root}${path}?${query}`, {
          method,
          headers: { 'X-MBX-APIKEY': options.apiKey },
          fetchImpl: options.fetchImpl,
          limiter: options.limiter,
          timeoutMs: callOptions.timeoutMs,
          retries: 0
        });
      } catch (error) {
        lastError = error;
        if (method !== 'GET' || attempt >= attempts - 1) throw error;
        // Never retry an IP ban; it only extends the ban.
        if (error instanceof BinanceApiError && error.httpStatus === 418) throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Binance request failed');
  };

  const getOpenAlgos = (symbol?: string, callOptions?: PrivateCallOptions) =>
    call<AlgoRow[]>('GET', '/fapi/v1/openAlgoOrders', { symbol }, callOptions);

  return {
    getBalance: () => call<BalanceRow[]>('GET', '/fapi/v2/balance'),
    getPositions: async () => (await call<PositionRow[]>('GET', '/fapi/v2/positionRisk')).filter((row) => Number(row.positionAmt) !== 0),
    getOpenAlgos,
    getOpenOrders: (symbol?: string) => call<unknown[]>('GET', '/fapi/v1/openOrders', { symbol }),
    getOrder: (symbol: string, orderId: number) => call<OrderRow>('GET', '/fapi/v1/order', { symbol, orderId }),
    getUserTrades: (symbol: string, options: { startTime?: number; limit?: number } = {}) =>
      call<UserTradeRow[]>('GET', '/fapi/v1/userTrades', {
        symbol,
        startTime: options.startTime,
        limit: options.limit ?? 200
      }),
    getIncome: (symbol: string, options: { startTime?: number; incomeType?: string; limit?: number } = {}) =>
      call<IncomeRow[]>('GET', '/fapi/v1/income', {
        symbol,
        startTime: options.startTime,
        incomeType: options.incomeType,
        limit: options.limit ?? 1000
      }),
    setLeverage: (symbol: string, leverage: number) => call('POST', '/fapi/v1/leverage', { symbol, leverage }),
    setMarginType: (symbol: string, marginType: 'ISOLATED' | 'CROSSED') =>
      call('POST', '/fapi/v1/marginType', { symbol, marginType }),
    placeOrder: (request: OrderRequest) =>
      call<OrderRow>('POST', '/fapi/v1/order', {
        symbol: request.symbol,
        side: request.side,
        type: request.type,
        quantity: request.quantity,
        price: request.price,
        timeInForce: request.timeInForce,
        reduceOnly: request.reduceOnly ? 'true' : undefined,
        newClientOrderId: request.newClientOrderId,
        newOrderRespType: request.newOrderRespType ?? 'RESULT'
      }),
    placeAlgoOrder: (request: AlgoRequest) =>
      call<AlgoRow>('POST', '/fapi/v1/algoOrder', {
        algoType: 'CONDITIONAL',
        symbol: request.symbol,
        side: request.side,
        positionSide: 'BOTH',
        type: request.type,
        triggerPrice: request.triggerPrice,
        workingType: 'MARK_PRICE',
        priceProtect: 'true',
        clientAlgoId: request.clientAlgoId,
        ...(request.closePosition ? { closePosition: 'true' } : {}),
        ...(request.quantity !== undefined ? { quantity: request.quantity, reduceOnly: 'true' } : {})
      }),
    cancelAlgo: (symbol: string, algoId: number) => call('DELETE', '/fapi/v1/algoOrder', { symbol, algoId }),
    cancelOrder: (symbol: string, orderId: number) => call('DELETE', '/fapi/v1/order', { symbol, orderId }),
    closePosition: (symbol: string, amount: number) =>
      call('POST', '/fapi/v1/order', {
        symbol,
        side: amount < 0 ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: Math.abs(amount),
        reduceOnly: 'true',
        newClientOrderId: `mc-close-${randomUUID().replace(/-/g, '').slice(0, 16)}`
      }),
    closePartial: (symbol: string, amount: number) =>
      call('POST', '/fapi/v1/order', {
        symbol,
        side: amount < 0 ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: Math.abs(amount),
        reduceOnly: 'true',
        newClientOrderId: `mc-part-${randomUUID().replace(/-/g, '').slice(0, 16)}`
      }),
    closeSymbol: async (symbol: string) => {
      // Close the position first so it stays protected; clean up leftover algos after.
      const positions = await call<PositionRow[]>('GET', '/fapi/v2/positionRisk', { symbol });
      const position = positions.find((row) => row.symbol === symbol && Number(row.positionAmt) !== 0);
      if (position) await call('POST', '/fapi/v1/order', {
        symbol,
        side: Number(position.positionAmt) < 0 ? 'BUY' : 'SELL',
        type: 'MARKET',
        quantity: Math.abs(Number(position.positionAmt)),
        reduceOnly: 'true',
        newClientOrderId: `mc-close-${randomUUID().replace(/-/g, '').slice(0, 16)}`
      });
      const algos = await getOpenAlgos(symbol);
      let cancelled = 0;
      for (const algo of algos) {
        try {
          await call('DELETE', '/fapi/v1/algoOrder', { symbol, algoId: algo.algoId });
          cancelled++;
        } catch { /* best effort; surface the remainder to the caller */ }
      }
      return { closed: Boolean(position), cancelledAlgos: cancelled, remainingAlgos: algos.length - cancelled };
    }
  };
}

export function privateClientFromEnv(limiter?: BinanceLimiter): PrivateClient | null {
  const apiKey = config.binance.apiKey;
  const apiSecret = config.binance.apiSecret;
  if (!apiKey || !apiSecret) return null;
  return createPrivateClient({ baseUrl: baseUrl(config.execEnv), apiKey, apiSecret, limiter });
}
