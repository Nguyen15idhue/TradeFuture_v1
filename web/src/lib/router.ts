/**
 * URL routing for the SPA. Every page/state is representable as a path so a
 * reload (or a shared link) restores exactly where the user was.
 */
import type { PageId } from './types';

export interface RouteState {
  page: PageId;
  symbol?: string;
  horizon?: number;
  side?: 1 | -1;
  refId?: string;
}

const PAGES: PageId[] = ['overview', 'scan', 'symbol', 'ticket', 'positions', 'journal', 'ops', 'settings', 'copilot'];

export function parseRoute(href: string): RouteState {
  let url: URL;
  try { url = new URL(href, 'http://localhost'); } catch { return { page: 'overview' }; }
  const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  const [head, symbolPart] = parts;
  if (head === 'symbol') {
    const horizon = Number(url.searchParams.get('h'));
    const side = Number(url.searchParams.get('s'));
    return {
      page: 'symbol',
      symbol: (symbolPart || 'BTCUSDT').toUpperCase(),
      horizon: Number.isFinite(horizon) && horizon > 0 ? Math.min(48, Math.floor(horizon)) : 8,
      side: side === -1 ? -1 : 1
    };
  }
  if (head === 'journal') {
    return { page: 'journal', refId: url.searchParams.get('refId') ?? '' };
  }
  if (head && PAGES.includes(head as PageId)) return { page: head as PageId };
  return { page: 'overview' };
}

export function routePath(state: RouteState): string {
  switch (state.page) {
    case 'symbol': {
      const params = new URLSearchParams({ h: String(state.horizon ?? 8), s: String(state.side ?? 1) });
      return `/symbol/${encodeURIComponent(state.symbol ?? 'BTCUSDT')}?${params}`;
    }
    case 'journal':
      return state.refId ? `/journal?refId=${encodeURIComponent(state.refId)}` : '/journal';
    case 'overview':
      return '/';
    default:
      return `/${state.page}`;
  }
}

export function pushRoute(state: RouteState): void {
  if (typeof window === 'undefined') return;
  const path = routePath(state);
  if (`${window.location.pathname}${window.location.search}` !== path) {
    window.history.pushState({ ...state }, '', path);
  }
}
