/**
 * F-04: one tiny invalidation bus shared by pages.
 * SSE events call invalidate(); each page subscribes only to the keys it owns.
 */
import { cacheClear } from './cache';

export type RefreshKey = 'overview' | 'scan' | 'positions' | 'reports' | 'logs' | 'ops' | 'ticket' | 'symbol';

const CACHE_KEYS: Record<RefreshKey, string[]> = {
  overview: ['overview:*', 'scan:*', 'status', 'risk', 'alerts:*', 'analytics', 'reports:*'],
  scan: ['scan:*'],
  positions: ['status', 'risk', 'alerts:*', 'trades:*'],
  reports: ['reports:*', 'trades:*'],
  logs: ['logs:*'],
  ops: ['ops:*', 'alerts:*'],
  ticket: ['plan:*'],
  symbol: ['fact:*', 'plan:*']
};

const listeners = new Map<RefreshKey, Set<() => void>>();

export function onRefresh(keys: RefreshKey | RefreshKey[], handler: () => void): () => void {
  const list = Array.isArray(keys) ? keys : [keys];
  const added: RefreshKey[] = [];
  for (const key of list) {
    let set = listeners.get(key);
    if (!set) {
      set = new Set();
      listeners.set(key, set);
    }
    set.add(handler);
    added.push(key);
  }
  return () => {
    for (const key of added) {
      const set = listeners.get(key);
      if (!set) continue;
      set.delete(handler);
      if (set.size === 0) listeners.delete(key);
    }
  };
}

export function invalidate(keys: RefreshKey | RefreshKey[]): void {
  const list = Array.isArray(keys) ? keys : [keys];
  for (const key of list) {
    for (const cacheKey of CACHE_KEYS[key]) cacheClear(cacheKey);
    const set = listeners.get(key);
    if (!set) continue;
    for (const handler of [...set]) {
      try { handler(); } catch { /* one page must not break the rest */ }
    }
  }
}
