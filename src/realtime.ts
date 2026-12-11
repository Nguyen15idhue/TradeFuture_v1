import type { BinanceClient } from './binance.js';
import type { PrivateClient, PositionRow } from './exchange/private.js';
import type { PlanStore } from './commands/planStore.js';
import type { ScanView } from './commands/scanService.js';
import type { Alert, AlertBus } from './alerts.js';
import type { KillSwitch } from './execution/killSwitch.js';
import type { SlowClock } from './slowClock.js';
import { logger } from './util/logger.js';

export interface StreamPrice {
  symbol: string;
  bid: number;
  ask: number;
  last: number;
  ts: number;
}

export interface StreamSnapshot {
  ts: number;
  sourceTs: { price: number; positions: number; alerts: number };
  watchlist: StreamPrice[];
  positions: PositionRow[];
  alerts: Alert[];
  scan: ScanView | null;
  slowVersion: number;
  killSwitch: { enabled: boolean; reason: string };
}

export type StreamEvent =
  | { type: 'snapshot'; data: StreamSnapshot }
  | { type: 'heartbeat'; data: { ts: number; sourceTs: StreamSnapshot['sourceTs']; slowVersion: number; killSwitch: StreamSnapshot['killSwitch'] } }
  | { type: 'alert'; data: Alert }
  | { type: 'scan'; data: ScanView };

export interface StreamHubDeps {
  dataClient: BinanceClient;
  privateClient?: PrivateClient | null;
  plans: PlanStore;
  alerts: AlertBus;
  killSwitch: KillSwitch;
  slowClock: SlowClock;
  /** Current scan state, included in every snapshot for late joiners. */
  scan?: () => ScanView | null;
  /** WebSocket price cache; when absent or stale, tick falls back to REST. */
  prices?: {
    get(symbol: string): StreamPrice | null;
    watch?(symbols: string[]): void;
  };
  /** Throttle REST bookTicker fallback while the WS feed is down (0 = every tick). */
  restFallbackMs?: number;
  /** Poll positions at most this often (0 = every tick). */
  positionsPollMs?: number;
  tickMs?: number;
  now?: () => number;
  /** Extra symbols the UI wants realtime (e.g. the symbol currently open). */
  extraSymbols?: () => string[];
  /** Send a full snapshot at least every N ticks even when the hash is unchanged. */
  snapshotEvery?: number;
}

const num = (value: string | undefined): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * F-02: one server-side tick drives every SSE subscriber.
 * It only fetches prices for symbols that matter (positions + open plans + extras),
 * never the whole universe on every tick.
 */
export class StreamHub {
  private readonly subscribers = new Set<(event: StreamEvent) => void>();
  private readonly now: () => number;
  private readonly tickMs: number;
  private readonly snapshotEvery: number;
  private readonly restFallbackMs: number;
  private readonly positionsPollMs: number;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribeAlerts: (() => void) | null = null;
  private lastHash = '';
  private lastTickAt = 0;
  private tickCount = 0;
  private lastLogAt = 0;
  private lastPositions: PositionRow[] = [];
  private lastPositionsAt = 0;
  private readonly fallbackAt = new Map<string, number>();
  private readonly lastBooks = new Map<string, StreamPrice>();

  constructor(private readonly deps: StreamHubDeps) {
    this.now = deps.now ?? Date.now;
    this.tickMs = Math.max(250, deps.tickMs ?? 1000);
    this.snapshotEvery = Math.max(1, deps.snapshotEvery ?? 5);
    this.restFallbackMs = Math.max(0, deps.restFallbackMs ?? 0);
    this.positionsPollMs = Math.max(0, deps.positionsPollMs ?? 0);
  }

  /** Last positions snapshot from the SSE poll (used by /api/status as a fast path). */
  positionsSnapshot(): { positions: PositionRow[]; at: number } {
    return { positions: this.lastPositions, at: this.lastPositionsAt };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => logger.warn('stream_tick_failed', { error }));
    }, this.tickMs);
    this.timer.unref?.();
    this.unsubscribeAlerts = this.deps.alerts.subscribe((alert) => {
      this.emit({ type: 'alert', data: alert });
    });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribeAlerts?.();
    this.unsubscribeAlerts = null;
  }

  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  /** Push an out-of-band event (e.g. live scan progress) to every subscriber. */
  publish(event: StreamEvent): void {
    this.emit(event);
  }

  status(): { running: boolean; lastTickAt: number; subscribers: number; tickMs: number } {
    return { running: Boolean(this.timer), lastTickAt: this.lastTickAt, subscribers: this.subscribers.size, tickMs: this.tickMs };
  }

  async tick(): Promise<{ sent: 'snapshot' | 'heartbeat' | 'none'; subscribers: number; symbols: number }> {
    const started = this.now();
    this.tickCount += 1;
    this.lastTickAt = started;
    if (this.subscribers.size === 0) {
      // Keep an ops-visible heartbeat even with no browser attached.
      if (started - this.lastLogAt >= 60_000) {
        this.lastLogAt = started;
        logger.debug('stream_tick', { tickMs: this.tickMs, subscribers: 0, symbols: 0, sent: 'none' });
      }
      return { sent: 'none', subscribers: 0, symbols: 0 };
    }

    const pollPositions = Boolean(this.deps.privateClient)
      && (this.positionsPollMs <= 0 || started - this.lastPositionsAt >= this.positionsPollMs);
    const positions = pollPositions
      ? (this.deps.privateClient
        ? await this.deps.privateClient.getPositions().catch(() => this.lastPositions)
        : [])
      : this.lastPositions;
    if (pollPositions) {
      this.lastPositions = positions;
      this.lastPositionsAt = started;
    }
    const symbols = new Set<string>(['BTCUSDT', 'ETHUSDT']);
    for (const plan of this.deps.plans.list()) {
      if (plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER') symbols.add(plan.plan.symbol);
    }
    for (const position of positions) symbols.add(position.symbol);
    for (const symbol of this.deps.extraSymbols?.() ?? []) symbols.add(symbol.toUpperCase());

    this.deps.prices?.watch?.([...symbols]);
    const books = await Promise.all([...symbols].map(async (symbol) => {
      const quote = this.deps.prices?.get(symbol);
      if (quote && started - quote.ts <= 15_000) {
        return { symbol, bid: quote.bid, ask: quote.ask, last: quote.last, ts: quote.ts } satisfies StreamPrice;
      }
      // WS missing/stale: keep the last REST quote, refresh at most every N ms.
      const lastFallback = this.fallbackAt.get(symbol) ?? 0;
      if (this.restFallbackMs > 0 && started - lastFallback < this.restFallbackMs) {
        return this.lastBooks.get(symbol) ?? null;
      }
      this.fallbackAt.set(symbol, started);
      try {
        const raw = await this.deps.dataClient.getBookTicker(symbol);
        const row = Array.isArray(raw) ? raw[0] : raw;
        if (!row) return this.lastBooks.get(symbol) ?? null;
        const bid = num(row.bidPrice);
        const ask = num(row.askPrice);
        if (!(bid > 0) || !(ask > 0)) return this.lastBooks.get(symbol) ?? null;
        const price = { symbol, bid, ask, last: (bid + ask) / 2, ts: started } satisfies StreamPrice;
        this.lastBooks.set(symbol, price);
        return price;
      } catch {
        return this.lastBooks.get(symbol) ?? null;
      }
    }));
    const watchlist = books.filter((row): row is StreamPrice => row !== null);
    const alerts = this.deps.alerts.recentAlerts(20);
    const killSwitch = this.deps.killSwitch.status();
    const scan = this.deps.scan?.() ?? null;
    const sourceTs = { price: started, positions: this.lastPositionsAt || started, alerts: alerts[0]?.ts ?? started };
    const snapshot: StreamSnapshot = {
      ts: started,
      sourceTs,
      watchlist,
      positions,
      alerts,
      scan,
      slowVersion: this.deps.slowClock.value(),
      killSwitch
    };

    const hash = JSON.stringify({
      watchlist: watchlist.map((row) => [row.symbol, row.bid, row.ask]),
      positions: positions.map((row) => [row.symbol, row.positionAmt, row.markPrice, row.unRealizedProfit]),
      scan: scan ? [scan.phase, scan.scanned, scan.finishedAt] : null,
      slowVersion: snapshot.slowVersion,
      killSwitch
    });
    const changed = hash !== this.lastHash;
    this.lastHash = hash;
    const sendSnapshot = changed || this.tickCount % this.snapshotEvery === 0;
    this.emit(sendSnapshot
      ? { type: 'snapshot', data: snapshot }
      : { type: 'heartbeat', data: { ts: started, sourceTs, slowVersion: snapshot.slowVersion, killSwitch } });

    if (started - this.lastLogAt >= 10_000) {
      this.lastLogAt = started;
      logger.debug('stream_tick', {
        tickMs: this.tickMs,
        subscribers: this.subscribers.size,
        symbols: symbols.size,
        sent: sendSnapshot ? 'snapshot' : 'heartbeat',
        durationMs: this.now() - started
      });
    }
    return { sent: sendSnapshot ? 'snapshot' : 'heartbeat', subscribers: this.subscribers.size, symbols: symbols.size };
  }

  private emit(event: StreamEvent): void {
    for (const listener of this.subscribers) {
      try { listener(event); } catch { /* one broken subscriber must not stop the rest */ }
    }
  }
}
