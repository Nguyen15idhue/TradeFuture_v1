import { logger } from '../util/logger.js';
import type { EnvName } from '../config.js';
import type { UniverseCounts, UniverseService } from '../universe.js';
import type { ScanRow, UniverseScanner } from './scan.js';

export type ScanPhase = 'idle' | 'running' | 'done' | 'error';

export interface ScanBatchRow {
  symbol: string;
  side: ScanRow['side'];
  pass: number;
}

/** Everything the UI needs to render the scanner live. */
export interface ScanView {
  phase: ScanPhase;
  key: string | null;
  env: string;
  hours: number;
  /** Symbols this scan intends to cover. */
  total: number;
  /** Universe size at scan start. */
  universeTotal: number;
  /** Symbols attempted so far (numerator of the progress bar). */
  scanned: number;
  /** Symbols that produced a row (some are skipped for too little history). */
  resolved: number;
  failed: number;
  pass6: number;
  pass7: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  intervalMs: number;
  nextAt: number | null;
  /** Earliest retry when Binance has IP-banned us (from the 418 message). */
  blockedUntil: number | null;
  ratePerSec: number;
  etaMs: number | null;
  /** The symbols finished in the latest chunk, for the live feed. */
  lastBatch: ScanBatchRow[];
}

export type ScanEventType = 'scan_started' | 'scan_progress' | 'scan_done' | 'scan_error';

export interface ScanEvent {
  type: ScanEventType;
  view: ScanView;
}

export interface ScanOutcome {
  ok: boolean;
  key: string;
  hours: number;
  at: number;
  total: number;
  scanned: number;
  failed: number;
  rows: ScanRow[];
  error: string | null;
  fromCache: boolean;
}

export interface ScanRequest {
  hours: number;
  /** 0/undefined = whole universe. */
  limit?: number;
  refresh?: boolean;
}

export interface ScanQueryResult {
  ok: boolean;
  reply: string;
  data: {
    asOf: number | null;
    stale: boolean;
    hours: number;
    gateCount: number;
    gates: string[];
    universe?: UniverseCounts;
    scanned: number;
    total: number;
    limit?: number;
    rows: ScanRow[];
    running: boolean;
    progress: ScanView;
    error: string | null;
  };
}

export interface ScanServiceDeps {
  universe: Pick<UniverseService, 'get'>;
  scanner: Pick<UniverseScanner, 'scan'>;
  /** Universe source: signals come from DATA_ENV, not the order venue. */
  scanEnv: EnvName;
  /** Background refresh interval; <= 0 disables the scheduler. */
  intervalMs?: number;
  cacheTtlMs?: number;
  /** Cooldown after an error (e.g. Binance 418) before an automatic retry. */
  retryMs?: number;
  /** Default max symbols per scan; 0 = whole universe. */
  limit?: number;
  defaultHours?: number;
  concurrency?: number;
  requestGapMs?: number;
  onResult?: (rows: ScanRow[], hours: number, at: number) => void;
  now?: () => number;
}

interface Latest {
  key: string;
  at: number;
  hours: number;
  total: number;
  scanned: number;
  failed: number;
  rows: ScanRow[];
  error: string | null;
  universe: UniverseCounts;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Binance 418 messages contain `banned until <epoch ms>`. */
const banUntilOf = (message: string, now: number): number | null => {
  const match = message.match(/banned until\s+(\d{10,})/i);
  const until = match ? Number(match[1]) : NaN;
  return Number.isFinite(until) && until > now ? until : null;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * A volume floor that leaves fewer than ~100 symbols makes ranking noisy and
 * hides the fact that the venue is liquid. Surface the threshold so the user
 * can decide to lower it instead of wondering why only ~94 symbols exist.
 */
export function smallUniverseNote(total: number, minQuoteVolume: number): string | null {
  if (!(total > 0) || total >= 100) return null;
  const threshold = Math.round(minQuoteVolume / 1_000_000);
  return `Universe chỉ ${total} symbol ở ngưỡng ≥${threshold}M; hạ MIN_QUOTE_VOLUME (20M → ~118, 10M → ~168) nếu muốn quét rộng hơn.`;
}

/**
 * One scanner for the whole process:
 * - single-flight: concurrent page loads / chat commands share one sweep;
 * - cache + background interval, so the UI always has a recent result;
 * - paced requests and fail-fast error state, so a Binance 418 cannot hang the web.
 */
export class ScanService {
  private latest: Latest | null = null;
  private inflight: Promise<ScanOutcome> | null = null;
  private inflightKey = '';
  private timer: NodeJS.Timeout | null = null;
  private kickTimer: NodeJS.Timeout | null = null;
  private banUntil: number | null = null;
  private readonly listeners = new Set<(event: ScanEvent) => void>();
  private readonly cacheTtlMs: number;
  private readonly intervalMs: number;
  private readonly retryMs: number;
  private readonly now: () => number;
  private state: ScanView;

  constructor(private readonly deps: ScanServiceDeps) {
    this.cacheTtlMs = Math.max(0, deps.cacheTtlMs ?? 60_000);
    this.intervalMs = Math.max(0, deps.intervalMs ?? 0);
    this.retryMs = Math.max(1_000, deps.retryMs ?? 30_000);
    this.now = deps.now ?? Date.now;
    this.state = this.idle();
  }

  private idle(): ScanView {
    return {
      phase: 'idle',
      key: null,
      env: this.deps.scanEnv,
      hours: this.deps.defaultHours ?? 8,
      total: 0,
      universeTotal: 0,
      scanned: 0,
      resolved: 0,
      failed: 0,
      pass6: 0,
      pass7: 0,
      startedAt: null,
      finishedAt: null,
      error: null,
      intervalMs: this.intervalMs,
      nextAt: null,
      blockedUntil: null,
      ratePerSec: 0,
      etaMs: null,
      lastBatch: []
    };
  }

  view(): ScanView {
    return { ...this.state, lastBatch: [...this.state.lastBatch] };
  }

  subscribe(listener: (event: ScanEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Keep the cache warm; first run is delayed so server boot is not blocked. */
  start(): void {
    if (this.intervalMs <= 0 || this.timer) return;
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.ensure({ hours: this.deps.defaultHours ?? 8, refresh: true });
    }, 1_500);
    this.kickTimer.unref?.();
    this.timer = setInterval(() => {
      if (this.state.phase === 'running') return;
      void this.ensure({ hours: this.deps.defaultHours ?? 8, refresh: true });
    }, this.intervalMs);
    this.timer.unref?.();
    logger.info('scan_scheduler_started', { intervalMs: this.intervalMs, hours: this.deps.defaultHours ?? 8 });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.timer = null;
    this.kickTimer = null;
  }

  /** Await a scan (used by chat/commands). Joins an in-flight sweep of the same key. */
  run(request: ScanRequest): Promise<ScanOutcome> {
    return this.ensure(request);
  }

  /**
   * Non-blocking read for the UI: return the last result immediately (even if it
   * is stale or a scan is running) and trigger a background refresh when needed.
   */
  query(request: ScanRequest & { rowLimit?: number }): ScanQueryResult {
    const hours = request.hours;
    const key = this.keyFor(request);
    const now = this.now();
    const cached = this.latest && this.latest.key === key ? this.latest : null;
    const stale = !cached || now - cached.at >= this.cacheTtlMs;
    if (stale) {
      void this.ensure(request).catch((error: unknown) => {
        logger.warn('scan_refresh_failed', { error: errorMessage(error) });
      });
    }
    const view = this.view();
    const rows = cached?.rows ?? [];
    const rowLimit = Math.max(1, Math.min(300, request.rowLimit ?? 120));
    const scanned = cached?.scanned ?? 0;
    const total = cached?.total ?? 0;
    const reply = view.phase === 'running'
      ? `Đang quét ${view.scanned}/${view.total || '?'} symbol (${hours}h)…`
      : cached
        ? `Quét ${rows.length}/${total} symbol (${hours}h, ${Math.max(0, Math.round((now - cached.at) / 1000))}s trước).`
        : `Chưa có kết quả quét ${hours}h; đang khởi động.`;
    return {
      ok: true,
      reply,
      data: {
        asOf: cached?.at ?? null,
        stale,
        hours,
        gateCount: rows[0]?.gates?.length ?? 7,
        gates: rows[0]?.gates ?? [],
        universe: cached?.universe,
        scanned: rows.length,
        total,
        limit: request.limit,
        rows: rows.slice(0, rowLimit),
        running: view.phase === 'running',
        progress: view,
        error: cached?.error ?? (view.phase === 'error' ? view.error : null)
      }
    };
  }

  private keyFor(request: ScanRequest): string {
    const raw = request.limit && request.limit > 0 ? request.limit : 0;
    // The UI asks for 1000 to mean "whole universe"; share that cache key with
    // the background scheduler instead of starting a duplicate sweep.
    const limit = raw >= 1_000 ? 0 : raw;
    return `${this.deps.scanEnv}:${request.hours}:${limit || 'all'}`;
  }

  private ensure(request: ScanRequest): Promise<ScanOutcome> {
    const key = this.keyFor(request);
    if (this.inflight) {
      if (this.inflightKey === key) return this.inflight;
      // Another horizon/limit is mid-sweep: wait for it, then run this request.
      return this.inflight
        .catch(() => null)
        .then(() => this.ensure(request));
    }
    const cached = this.latest;
    if (!request.refresh && cached && cached.key === key && this.now() - cached.at < this.cacheTtlMs) {
      return Promise.resolve({
        ok: true,
        key,
        hours: cached.hours,
        at: cached.at,
        total: cached.total,
        scanned: cached.scanned,
        failed: cached.failed,
        rows: cached.rows,
        error: cached.error,
        fromCache: true
      });
    }
    // After a ban/outage, do not hammer Binance on every page load. A manual
    // refresh bypasses the short error cooldown, but never an active IP ban.
    const now = this.now();
    const bannedUntil = this.banUntil ?? 0;
    const errorRetryAt = !request.refresh && this.state.phase === 'error' && this.state.finishedAt !== null
      ? this.state.finishedAt + this.retryMs
      : 0;
    const blockedUntil = Math.max(bannedUntil, errorRetryAt);
    if (now < blockedUntil) {
      return Promise.resolve({
        ok: false,
        key,
        hours: request.hours,
        at: this.state.finishedAt ?? now,
        total: this.state.total,
        scanned: this.state.resolved,
        failed: this.state.failed,
        rows: [],
        error: this.state.error,
        fromCache: false
      });
    }
    if (this.banUntil !== null && now >= this.banUntil) this.banUntil = null;

    const startedAt = this.now();
    this.state = {
      ...this.state,
      phase: 'running',
      key,
      hours: request.hours,
      total: 0,
      scanned: 0,
      resolved: 0,
      failed: 0,
      pass6: 0,
      pass7: 0,
      startedAt,
      finishedAt: null,
      error: null,
      nextAt: null,
      blockedUntil: null,
      ratePerSec: 0,
      etaMs: null,
      lastBatch: []
    };
    this.emit('scan_started');
    logger.info('scan_started', { key, hours: request.hours, limit: request.limit ?? 'all' });

    this.inflightKey = key;
    const task = this.execute(request, key).finally(() => {
      this.inflight = null;
      this.inflightKey = '';
    });
    this.inflight = task;
    return task;
  }

  private async execute(request: ScanRequest, key: string): Promise<ScanOutcome> {
    const startedAt = this.state.startedAt ?? this.now();
    try {
      const snapshot = await this.deps.universe.get(this.deps.scanEnv);
      const requested = request.limit && request.limit > 0
        ? request.limit
        : this.deps.limit && this.deps.limit > 0
          ? this.deps.limit
          : snapshot.entries.length;
      const limit = Math.max(1, Math.min(snapshot.entries.length, requested));
      this.state = { ...this.state, total: limit, universeTotal: snapshot.counts.total };

      const rows = await this.deps.scanner.scan(snapshot.entries, {
        limit,
        hours: request.hours,
        concurrency: this.deps.concurrency ?? 8,
        requestGapMs: this.deps.requestGapMs ?? 80,
        onProgress: (update) => {
          const elapsedSec = Math.max(0.5, (this.now() - startedAt) / 1000);
          const ratePerSec = round1(update.scanned / elapsedSec);
          const resolved = this.state.resolved + update.batch.length;
          const pass6 = this.state.pass6 + update.batch.filter((row) => row.pass >= 6).length;
          const pass7 = this.state.pass7 + update.batch.filter((row) => row.pass >= 7).length;
          const remaining = Math.max(0, update.total - update.scanned);
          this.state = {
            ...this.state,
            scanned: update.scanned,
            resolved,
            failed: update.failed,
            pass6,
            pass7,
            ratePerSec,
            etaMs: ratePerSec > 0 ? Math.round((remaining / ratePerSec) * 1000) : null,
            error: update.error ?? this.state.error,
            lastBatch: update.batch.slice(0, 10).map((row) => ({ symbol: row.symbol, side: row.side, pass: row.pass }))
          };
          this.emit('scan_progress');
        }
      });

      const at = this.now();
      const pass6 = rows.filter((row) => row.pass >= 6).length;
      const pass7 = rows.filter((row) => row.pass >= 7).length;
      this.latest = {
        key,
        at,
        hours: request.hours,
        total: limit,
        scanned: this.state.scanned || limit,
        failed: this.state.failed,
        rows,
        error: null,
        universe: snapshot.counts
      };
      this.deps.onResult?.(rows, request.hours, at);
      this.state = {
        ...this.state,
        phase: 'done',
        scanned: this.latest.scanned,
        resolved: rows.length,
        pass6,
        pass7,
        finishedAt: at,
        error: null,
        lastBatch: [],
        blockedUntil: null,
        ratePerSec: round1(this.latest.scanned / Math.max(0.5, (at - startedAt) / 1000)),
        etaMs: 0,
        nextAt: this.intervalMs > 0 ? at + this.intervalMs : null
      };
      this.emit('scan_done');
      logger.info('scan_done', {
        key,
        rows: rows.length,
        total: limit,
        failed: this.state.failed,
        durationMs: at - startedAt,
        pass6
      });
      return {
        ok: true,
        key,
        hours: request.hours,
        at,
        total: limit,
        scanned: this.latest.scanned,
        failed: this.state.failed,
        rows,
        error: null,
        fromCache: false
      };
    } catch (error) {
      const message = errorMessage(error);
      const at = this.now();
      const bannedUntil = banUntilOf(message, at);
      this.banUntil = bannedUntil;
      const nextAt = Math.max(bannedUntil ?? 0, this.intervalMs > 0 ? at + this.intervalMs : 0);
      this.state = {
        ...this.state,
        phase: 'error',
        finishedAt: at,
        error: message,
        etaMs: null,
        lastBatch: [],
        blockedUntil: bannedUntil,
        nextAt: nextAt > at ? nextAt : null
      };
      this.emit('scan_error');
      logger.warn('scan_failed', { key, error: message, durationMs: at - startedAt });
      return {
        ok: false,
        key,
        hours: request.hours,
        at,
        total: this.state.total,
        scanned: this.state.resolved,
        failed: this.state.failed,
        rows: [],
        error: message,
        fromCache: false
      };
    }
  }

  private emit(type: ScanEventType): void {
    const view = this.view();
    for (const listener of this.listeners) {
      try {
        listener({ type, view });
      } catch {
        // One broken SSE subscriber must not stop the scan.
      }
    }
  }
}
