import { logger } from '../util/logger.js';

export interface PriceQuote {
  symbol: string;
  bid: number;
  ask: number;
  last: number;
  ts: number;
  /** Binance aggTrade timestamp; absent when `last` is only a bid/ask mid. */
  lastTradeTs?: number;
}

interface WsLike {
  readyState: number;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
}

type WsCtor = new (url: string) => WsLike;

const GlobalWs = (globalThis as { WebSocket?: WsCtor }).WebSocket;

export interface PriceFeedOptions {
  /** wss://fstream.binance.com for prod market data. */
  baseUrl?: string;
  now?: () => number;
  reconnectMs?: number;
  WebSocketImpl?: WsCtor;
}

/**
 * One Binance combined-stream connection for the symbols the UI actually
 * watches (BTC/ETH + positions + open plans). Replaces the 1s REST bookTicker
 * polling: live prices without spending request weight.
 */
export class PriceFeed {
  private readonly baseUrl: string;
  private readonly now: () => number;
  private readonly reconnectBaseMs: number;
  private readonly Ws: WsCtor | undefined;

  private wanted = new Set<string>();
  private readonly quotes = new Map<string, PriceQuote>();
  private socket: WsLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stopped = true;
  private lastMessageAt = 0;
  private reconnects = 0;
  private lastError = '';

  constructor(options: PriceFeedOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'wss://fstream.binance.com').replace(/\/+$/, '');
    this.now = options.now ?? Date.now;
    this.reconnectBaseMs = Math.max(500, options.reconnectMs ?? 1_000);
    this.Ws = options.WebSocketImpl ?? GlobalWs;
  }

  start(symbols: string[] = []): void {
    this.stopped = false;
    if (symbols.length > 0) {
      this.wanted = new Set(symbols.map((symbol) => symbol.toUpperCase()));
    }
    if (!this.Ws) {
      this.lastError = 'WebSocket không khả dụng trên runtime này';
      logger.warn('price_feed_unavailable', { reason: this.lastError });
      return;
    }
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // already closed
    }
  }

  /** Add/remove symbols; reconnects only when the set actually changes. */
  watch(symbols: string[]): void {
    const next = new Set(symbols.map((symbol) => symbol.toUpperCase()).filter(Boolean));
    if (next.size === this.wanted.size && [...next].every((symbol) => this.wanted.has(symbol))) return;
    this.wanted = next;
    if (this.stopped) return;
    if (next.size === 0) {
      this.socket?.close();
      this.socket = null;
      return;
    }
    this.reconnectNow();
  }

  get(symbol: string): PriceQuote | null {
    return this.quotes.get(symbol.toUpperCase()) ?? null;
  }

  status(): {
    enabled: boolean;
    connected: boolean;
    symbols: number;
    quotes: number;
    lastMessageAt: number;
    reconnects: number;
    lastError: string;
  } {
    return {
      enabled: Boolean(this.Ws),
      connected: this.socket?.readyState === 1,
      symbols: this.wanted.size,
      quotes: this.quotes.size,
      lastMessageAt: this.lastMessageAt,
      reconnects: this.reconnects,
      lastError: this.lastError
    };
  }

  private connect(): void {
    if (this.stopped || !this.Ws) return;
    if (this.wanted.size === 0) return;
    const streams = [...this.wanted]
      .flatMap((symbol) => [`${symbol.toLowerCase()}@bookTicker`, `${symbol.toLowerCase()}@aggTrade`])
      .join('/');
    const url = `${this.baseUrl}/stream?streams=${streams}`;

    let socket: WsLike;
    try {
      socket = new this.Ws(url);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.lastError = '';
      logger.info('price_feed_connected', { symbols: this.wanted.size });
    };
    socket.onmessage = (event) => this.handle(event.data);
    socket.onerror = () => {
      this.lastError = 'ws error';
      try {
        socket.close();
      } catch {
        // ignore
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.scheduleReconnect();
    };
  }

  private handle(raw: unknown): void {
    if (typeof raw !== 'string') return;
    try {
      const parsed = JSON.parse(raw) as { data?: Record<string, unknown> } & Record<string, unknown>;
      const data = (parsed.data ?? parsed) as Record<string, unknown>;
      const symbol = String(data.s ?? '').toUpperCase();
      if (!symbol) return;
      const ts = this.now();
      const previous = this.quotes.get(symbol);

      // aggTrade carries the real traded price; bookTicker only gives bid/ask.
      // A-03 needs a last trade for R/checkpoint decisions, so both streams are
      // subscribed and the mid is used only until the first trade arrives.
      if (data.e === 'aggTrade') {
        const price = Number(data.p);
        if (!(price > 0)) return;
        const tradedAt = Number(data.T);
        this.quotes.set(symbol, {
          symbol,
          bid: previous?.bid ?? price,
          ask: previous?.ask ?? price,
          last: price,
          lastTradeTs: Number.isFinite(tradedAt) && tradedAt > 0 ? tradedAt : ts,
          ts
        });
        this.lastMessageAt = ts;
        return;
      }

      const bid = Number(data.b);
      const ask = Number(data.a);
      if (!(bid > 0) || !(ask > 0)) return;
      this.quotes.set(symbol, {
        symbol,
        bid,
        ask,
        last: previous?.lastTradeTs ? previous.last : (bid + ask) / 2,
        ...(previous?.lastTradeTs ? { lastTradeTs: previous.lastTradeTs } : {}),
        ts
      });
      this.lastMessageAt = ts;
    } catch {
      // A malformed frame must not kill the feed.
    }
  }

  private reconnectNow(): void {
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // ignore
    }
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.connect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnects += 1;
    const delay = Math.min(30_000, this.reconnectBaseMs * 2 ** Math.min(5, this.attempt));
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }
}
