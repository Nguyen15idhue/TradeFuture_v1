import { logger } from './logger.js';

export type LimiterPriority = 'high' | 'normal' | 'low';

export interface BinanceLimiterOptions {
  /** Weight budget per minute. Binance IP limit is 2400/min; keep headroom. */
  weightPerMinute?: number;
  /** Hard cap on outbound requests per second (burst guard). */
  maxRequestsPerSecond?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Persist a 418 ban so a restart does not probe during the ban. */
  onBan?: (until: number) => void;
  /** Initial ban (ms epoch), usually restored from the DB. */
  banUntil?: number;
}

export interface LimiterStatus {
  weightPerMinute: number;
  maxRequestsPerSecond: number;
  tokens: number;
  queued: number;
  banUntil: number | null;
  pauseUntil: number | null;
  requestsLastSecond: number;
}

const PRIORITY_INDEX: Record<LimiterPriority, number> = { high: 0, normal: 1, low: 2 };

interface Waiter {
  weight: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

export class BinanceBanError extends Error {
  constructor(public readonly until: number) {
    super(`Binance đang chặn IP (banned until ${until}) — không gửi request`);
    this.name = 'BinanceBanError';
  }
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One weight-aware token bucket for every Binance REST call of this process.
 *
 * - Each endpoint declares its Binance weight; the bucket refills continuously
 *   and never exceeds `weightPerMinute` (default 1200, i.e. 50% of 2400).
 * - A request-rate cap (`maxRequestsPerSecond`) stops burst storms regardless
 *   of weight.
 * - Priority queues let a plan/factpack request overtake a 477-symbol scan.
 * - On 418 the limiter stores the ban and rejects queued callers immediately;
 *   no request is sent again until the ban expires.
 */
export class BinanceLimiter {
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly maxRps: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onBan?: (until: number) => void;

  private tokens: number;
  private lastRefill: number;
  private banUntil: number;
  private pauseUntil = 0;
  private readonly requests: number[] = [];
  private readonly queues: Waiter[][] = [[], [], []];
  private pumping = false;

  constructor(options: BinanceLimiterOptions = {}) {
    this.capacity = Math.max(1, options.weightPerMinute ?? 1_200);
    this.refillPerMs = this.capacity / 60_000;
    this.maxRps = Math.max(1, options.maxRequestsPerSecond ?? 10);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.onBan = options.onBan;
    this.banUntil = Math.max(0, options.banUntil ?? 0);
    this.tokens = this.capacity;
    this.lastRefill = this.now();
  }

  /** Wait for a slot before sending a request. Rejects at once during a ban. */
  acquire(weight = 1, priority: LimiterPriority = 'normal'): Promise<void> {
    const now = this.now();
    if (this.banUntil > now) return Promise.reject(new BinanceBanError(this.banUntil));
    return new Promise<void>((resolve, reject) => {
      this.queues[PRIORITY_INDEX[priority]]!.push({ weight: Math.max(1, Math.ceil(weight)), resolve, reject });
      void this.pump();
    });
  }

  /** A 418 was received: block everything until Binance's timestamp. */
  recordBan(until: number): void {
    if (!Number.isFinite(until) || until <= 0) return;
    if (until <= this.banUntil) return;
    this.banUntil = until;
    const error = new BinanceBanError(until);
    for (const queue of this.queues) {
      for (const waiter of queue.splice(0)) waiter.reject(error);
    }
    logger.warn('binance_ip_banned', { until: new Date(until).toISOString(), banMs: until - this.now() });
    try {
      this.onBan?.(until);
    } catch {
      // Persistence must never break the limiter.
    }
  }

  /** Restore a ban loaded from storage without re-persisting it. */
  setBan(until: number): void {
    if (Number.isFinite(until) && until > this.banUntil) this.banUntil = until;
  }

  /** A 429 asked us to slow down; pause the whole bucket for a short while. */
  pause(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.pauseUntil = Math.max(this.pauseUntil, this.now() + ms);
  }

  status(): LimiterStatus {
    const now = this.now();
    return {
      weightPerMinute: this.capacity,
      maxRequestsPerSecond: this.maxRps,
      tokens: Math.round(this.tokens * 10) / 10,
      queued: this.queues.reduce((sum, queue) => sum + queue.length, 0),
      banUntil: this.banUntil > now ? this.banUntil : null,
      pauseUntil: this.pauseUntil > now ? this.pauseUntil : null,
      requestsLastSecond: this.requests.filter((at) => now - at < 1_000).length
    };
  }

  private peek(): Waiter | null {
    for (const queue of this.queues) {
      const waiter = queue[0];
      if (waiter) return waiter;
    }
    return null;
  }

  private take(waiter: Waiter): void {
    for (const queue of this.queues) {
      if (queue[0] === waiter) {
        queue.shift();
        return;
      }
    }
  }

  private refill(now: number): void {
    if (now <= this.lastRefill) return;
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefill) * this.refillPerMs);
    this.lastRefill = now;
  }

  private waitFor(weight: number, now: number): number {
    if (this.banUntil > now) return this.banUntil - now + 250;
    const pauseWait = Math.max(0, this.pauseUntil - now);
    while (this.requests.length > 0 && now - this.requests[0]! >= 1_000) this.requests.shift();
    const rpsWait = this.requests.length >= this.maxRps ? this.requests[0]! + 1_000 - now : 0;
    this.refill(now);
    const tokenWait = this.tokens >= weight ? 0 : Math.ceil((weight - this.tokens) / this.refillPerMs);
    return Math.max(pauseWait, rpsWait, tokenWait, 0);
  }

  private consume(weight: number, now: number): void {
    this.refill(now);
    this.tokens = Math.max(0, this.tokens - weight);
    this.requests.push(now);
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const waiter = this.peek();
        if (!waiter) return;
        const now = this.now();
        if (this.banUntil > now) {
          const error = new BinanceBanError(this.banUntil);
          for (const queue of this.queues) {
            for (const queued of queue.splice(0)) queued.reject(error);
          }
          return;
        }
        const wait = this.waitFor(waiter.weight, now);
        if (wait > 0) {
          await this.sleep(wait);
          continue;
        }
        this.take(waiter);
        this.consume(waiter.weight, now);
        waiter.resolve();
      }
    } finally {
      this.pumping = false;
    }
  }
}
