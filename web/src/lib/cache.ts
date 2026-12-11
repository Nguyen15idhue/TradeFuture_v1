/**
 * Tiny in-memory cache so navigating back to a page shows data immediately
 * instead of re-scraping the API. Entries expire; SSE invalidations evict them.
 */
import { api } from './api';

interface Entry { data: unknown; at: number }

const store = new Map<string, Entry>();

export function cacheGet<T>(key: string, ttlMs: number, now = Date.now()): T | null {
  const entry = store.get(key);
  if (!entry) return null;
  if (now - entry.at > ttlMs) { store.delete(key); return null; }
  return entry.data as T;
}

export function cacheSet<T>(key: string, data: T, now = Date.now()): T {
  store.set(key, { data, at: now });
  return data;
}

/** Pass `prefix:*` to evict a family, or omit the argument to clear everything. */
export function cacheClear(match?: string): number {
  let removed = 0;
  if (!match) {
    removed = store.size;
    store.clear();
    return removed;
  }
  const prefix = match.endsWith('*') ? match.slice(0, -1) : null;
  for (const key of [...store.keys()]) {
    if (prefix ? key.startsWith(prefix) : key === match) { store.delete(key); removed += 1; }
  }
  return removed;
}

export async function cachedFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  now = Date.now()
): Promise<{ data: T; cached: boolean }> {
  const hit = cacheGet<T>(key, ttlMs, now);
  if (hit !== null) return { data: hit, cached: true };
  const data = await fetcher();
  return { data: cacheSet(key, data, now), cached: false };
}

/** Drop-in replacement for `api()` on read endpoints. */
export async function cachedApi<T>(key: string, ttlMs: number, path: string): Promise<T> {
  return (await cachedFetch<T>(key, ttlMs, () => api<T>(path))).data;
}
