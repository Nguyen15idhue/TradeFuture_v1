import { describe, expect, it } from 'vitest';
import { parseRoute, routePath } from './router';

describe('SPA routing', () => {
  it('restores the current page after a reload', () => {
    expect(parseRoute('http://localhost/positions').page).toBe('positions');
    expect(parseRoute('http://localhost/copilot').page).toBe('copilot');
    expect(parseRoute('http://localhost/settings').page).toBe('settings');
    expect(parseRoute('http://localhost/anything-unknown').page).toBe('overview');
  });

  it('keeps symbol, horizon and side in the URL', () => {
    const route = parseRoute('http://localhost/symbol/BTCUSDT?h=12&s=-1');
    expect(route).toEqual({ page: 'symbol', symbol: 'BTCUSDT', horizon: 12, side: -1 });
    expect(routePath(route)).toBe('/symbol/BTCUSDT?h=12&s=-1');
  });

  it('keeps the journal plan filter in the URL', () => {
    const route = parseRoute('http://localhost/journal?refId=pln_abc123');
    expect(route.refId).toBe('pln_abc123');
    expect(routePath(route)).toBe('/journal?refId=pln_abc123');
    expect(routePath({ page: 'journal', refId: '' })).toBe('/journal');
  });
});
