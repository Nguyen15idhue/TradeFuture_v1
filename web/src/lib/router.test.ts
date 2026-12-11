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

  it('routes the new report and log pages, and drops the old journal page', () => {
    expect(parseRoute('http://localhost/reports').page).toBe('reports');
    expect(parseRoute('http://localhost/logs').page).toBe('logs');
    expect(routePath({ page: 'reports' })).toBe('/reports');
    expect(routePath({ page: 'logs' })).toBe('/logs');
    expect(parseRoute('http://localhost/journal').page).toBe('overview');
  });
});
