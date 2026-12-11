import { getControlToken } from './api';

export type StreamStatus = 'idle' | 'connecting' | 'connected' | 'offline' | 'unauthorized';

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
  positions: Array<Record<string, unknown>>;
  alerts: Array<Record<string, unknown> & { id?: string; ts?: number }>;
  scan?: ScanView | null;
  slowVersion: number;
  killSwitch: { enabled: boolean; reason: string };
}

export type ScanPhase = 'idle' | 'running' | 'done' | 'error';

export interface ScanBatchRow {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'NONE';
  pass: number;
}

/** Live scanner state pushed by the server (event `scan` and inside snapshots). */
export interface ScanView {
  phase: ScanPhase;
  key: string | null;
  env: string;
  hours: number;
  total: number;
  universeTotal: number;
  scanned: number;
  resolved: number;
  failed: number;
  pass6: number;
  pass7: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  intervalMs: number;
  nextAt: number | null;
  blockedUntil: number | null;
  ratePerSec: number;
  etaMs: number | null;
  lastBatch: ScanBatchRow[];
}

export interface StreamMessage {
  type: 'ready' | 'heartbeat' | 'snapshot' | 'alert' | 'scan';
  data: unknown;
}

type Listener = (message: StreamMessage) => void;
type StatusListener = (status: StreamStatus) => void;
type SlowListener = (version: number) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<StatusListener>();
const slowListeners = new Set<SlowListener>();
const seenAlerts = new Set<string>();

let source: EventSource | null = null;
let status: StreamStatus = 'idle';
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
let lastSlowVersion = 0;

export function getStreamStatus(): StreamStatus {
  return status;
}

export function subscribeStream(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function subscribeStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => statusListeners.delete(listener);
}

export function subscribeSlow(listener: SlowListener): () => void {
  slowListeners.add(listener);
  listener(lastSlowVersion);
  return () => slowListeners.delete(listener);
}

function setStatus(next: StreamStatus): void {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener(next);
}

function emit(message: StreamMessage): void {
  for (const listener of listeners) listener(message);
}

function rememberAlert(id: string | undefined): boolean {
  if (!id || id === 'deduped') return true;
  if (seenAlerts.has(id)) return false;
  seenAlerts.add(id);
  if (seenAlerts.size > 300) {
    const first = seenAlerts.values().next().value;
    if (first) seenAlerts.delete(first);
  }
  return true;
}

function noteSlow(version: unknown): void {
  if (typeof version !== 'number' || version === lastSlowVersion) return;
  lastSlowVersion = version;
  for (const listener of slowListeners) listener(version);
}

function scheduleRetry(): void {
  if (retryTimer) return;
  const delay = Math.min(30_000, 1_000 * 2 ** attempt);
  attempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    startStream();
  }, delay);
}

async function probeAuth(token: string): Promise<boolean> {
  try {
    const response = await fetch('/api/auth/me', {
      headers: token ? { 'x-control-token': token } : {}
    });
    if (!response.ok) return false;
    const body = await response.json() as { authenticated?: boolean; tokenValid?: boolean };
    return body.authenticated === true || body.tokenValid === true;
  } catch {
    return true; // Network failure is offline, not an auth failure.
  }
}

export function startStream(): void {
  const token = getControlToken();
  if (source) source.close();
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  setStatus('connecting');
  // Browser sessions use the HttpOnly cookie; API scripts may still pass a token.
  const url = token ? `/api/stream?token=${encodeURIComponent(token)}` : '/api/stream';
  const next = new EventSource(url);
  source = next;

  next.addEventListener('open', () => {
    attempt = 0;
    setStatus('connected');
  });

  const handle = (type: StreamMessage['type']) => (event: MessageEvent<string>) => {
    let data: unknown = null;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (type === 'snapshot') {
      const snapshot = data as StreamSnapshot;
      noteSlow(snapshot.slowVersion);
      const alerts = snapshot.alerts ?? [];
      const fresh = alerts.filter((alert) => rememberAlert(alert.id));
      if (fresh.length !== alerts.length) {
        data = { ...snapshot, alerts: fresh };
      }
    } else if (type === 'heartbeat') {
      noteSlow((data as { slowVersion?: number }).slowVersion);
    } else if (type === 'alert') {
      const alert = data as { id?: string };
      if (!rememberAlert(alert.id)) return;
    }
    if (type === 'ready' || type === 'heartbeat') setStatus('connected');
    emit({ type, data });
  };

  next.addEventListener('ready', handle('ready'));
  next.addEventListener('heartbeat', handle('heartbeat'));
  next.addEventListener('snapshot', handle('snapshot'));
  next.addEventListener('alert', handle('alert'));
  next.addEventListener('scan', handle('scan'));

  next.addEventListener('error', () => {
    if (source !== next) return;
    next.close();
    source = null;
    void (async () => {
      if (await probeAuth(token)) {
        setStatus('offline');
        scheduleRetry();
      } else {
        setStatus('unauthorized');
        try { window.dispatchEvent(new Event('copilot:unauthorized')); } catch { /* no window */ }
      }
    })();
  });
}

export function stopStream(): void {
  if (source) source.close();
  source = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  attempt = 0;
  setStatus('idle');
}

export function restartStream(): void {
  stopStream();
  seenAlerts.clear();
  lastSlowVersion = 0;
  startStream();
}
