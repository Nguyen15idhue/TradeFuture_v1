import { describe, expect, it, vi } from 'vitest';
import { cacheClear, cacheGet, cacheSet, cachedFetch } from './cache';

describe('RAM cache', () => {
  it('serves fresh entries and expires old ones', () => {
    cacheClear();
    cacheSet('scan:8', { rows: [1, 2] }, 1000);
    expect(cacheGet('scan:8', 1000, 1500)).toEqual({ rows: [1, 2] });
    expect(cacheGet('scan:8', 1000, 2501)).toBeNull();
  });

  it('evicts a family without touching other keys', () => {
    cacheClear();
    cacheSet('scan:8', 'a', 0);
    cacheSet('scan:12', 'b', 0);
    cacheSet('status', 'c', 0);
    expect(cacheClear('scan:*')).toBe(2);
    expect(cacheGet('scan:8', 1000, 0)).toBeNull();
    expect(cacheGet('status', 1000, 0)).toBe('c');

    expect(cacheClear('status')).toBe(1);
    expect(cacheGet('status', 1000, 0)).toBeNull();
  });

  it('does not re-scrape when a cached payload is still fresh', async () => {
    cacheClear();
    const fetcher = vi.fn(async () => ({ scanned: 7 }));
    const first = await cachedFetch('scan:12', 30_000, fetcher, 10_000);
    const second = await cachedFetch('scan:12', 30_000, fetcher, 20_000);
    expect(first).toEqual({ data: { scanned: 7 }, cached: false });
    expect(second).toEqual({ data: { scanned: 7 }, cached: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
