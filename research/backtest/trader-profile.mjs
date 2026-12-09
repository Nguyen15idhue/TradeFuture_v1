// Profile a Binance copy-trading lead from public position history.
// Usage: node research/backtest/trader-profile.mjs <portfolioId>
import fs from 'node:fs';
import path from 'node:path';

const id = process.argv[2] || '4954939000240529664';
const H = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
  accept: 'application/json',
  'content-type': 'application/json',
  'accept-language': 'vi-VN,vi;q=0.9',
  referer: `https://www.binance.com/vi/copy-trading/lead-details/${id}`,
  clienttype: 'web',
};
const BASE = 'https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade';

async function post(p, body, tries = 4) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(BASE + p, { method: 'POST', headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    if (j.code === '000000') return j;
    if (j.code === '11012005') { await new Promise((x) => setTimeout(x, 1200 * (i + 1))); continue; }
    return j;
  }
  return null;
}

async function all(p, size = 100) {
  const out = [];
  let page = 1;
  let total = Infinity;
  while (out.length < total && page <= 30) {
    const j = await post(p, { portfolioId: id, pageNumber: page, pageSize: size });
    if (!j || !j.data || !j.data.list) break;
    total = j.data.total;
    out.push(...j.data.list);
    if (j.data.list.length < size) break;
    page++;
    await new Promise((x) => setTimeout(x, 200));
  }
  return { total, list: out };
}

const num = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '');
const pct = (v, d = 2) => (Number.isFinite(v) ? (v * 100).toFixed(d) + '%' : '');

// Classify symbols with the exchange's own contractType (no hardcoded guess).
let TRADFI = new Set();
try {
  const ex = await (await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo', { signal: AbortSignal.timeout(20000) })).json();
  TRADFI = new Set(ex.symbols.filter((s) => s.contractType === 'TRADIFI_PERPETUAL').map((s) => s.symbol));
} catch (e) {
  console.log('exchangeInfo failed:', e.message);
}

const pos = await all('/lead-portfolio/position-history', 200);
const trades = await all('/lead-portfolio/trade-history', 100);
const rows = pos.list.map((p) => ({
  symbol: p.symbol,
  side: p.side,
  opened: p.opened,
  closed: p.closed,
  holdMin: (p.closed - p.opened) / 60000,
  pnl: +p.closingPnl,
  qty: +p.maxOpenInterest,
  entry: +p.avgCost,
  exit: +p.avgClosePrice,
  notional: +p.maxOpenInterest * +p.avgCost,
  leverage: +p.leverage,
  roi: +p.roi,
  isolated: p.isolated,
})).filter((r) => Number.isFinite(r.pnl)).sort((a, b) => a.closed - b.closed);

const wins = rows.filter((r) => r.pnl > 0);
const losses = rows.filter((r) => r.pnl < 0);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const gp = sum(wins.map((r) => r.pnl));
const gl = -sum(losses.map((r) => r.pnl));
const avg = (a) => (a.length ? sum(a) / a.length : NaN);
const med = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const quant = (a, q) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

let eq = 0, peak = 0, dd = 0, ddAt = null;
for (const r of rows) { eq += r.pnl; if (eq > peak) peak = eq; if (peak - eq > dd) { dd = peak - eq; ddAt = r.closed; } }

const byMonth = new Map();
for (const r of rows) {
  const d = new Date(r.closed);
  const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  byMonth.set(k, (byMonth.get(k) || 0) + r.pnl);
}

const bySymbol = new Map();
for (const r of rows) {
  const b = bySymbol.get(r.symbol) || { n: 0, pnl: 0, notional: 0 };
  b.n++; b.pnl += r.pnl; b.notional += r.notional;
  bySymbol.set(r.symbol, b);
}

const isTradfi = (s) => TRADFI.has(s);
const tradfi = rows.filter((r) => isTradfi(r.symbol));
const crypto = rows.filter((r) => !isTradfi(r.symbol));

// Concurrency from intervals
const events = [];
for (const r of rows) { events.push([r.opened, 1]); events.push([r.closed, -1]); }
events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
let cur = 0, maxConc = 0;
for (const [, d] of events) { cur += d; if (cur > maxConc) maxConc = cur; }

const first = rows[0]?.closed, last = rows[rows.length - 1]?.closed;
const days = (last - first) / 86400000;

const out = {
  portfolioId: id,
  positions: rows.length,
  trades: trades.total,
  positionsPerDay: +(rows.length / days).toFixed(2),
  fillsPerPosition: +(trades.total / rows.length).toFixed(1),
  window: { from: new Date(rows[0].opened).toISOString(), to: new Date(last).toISOString(), days: +days.toFixed(1) },
  pnl: { total: +sum(rows.map((r) => r.pnl)).toFixed(2), grossWin: +gp.toFixed(2), grossLoss: +gl.toFixed(2), pf: +(gl > 0 ? gp / gl : Infinity).toFixed(2) },
  winRate: +(wins.length / rows.length).toFixed(4),
  avgWin: +avg(wins.map((r) => r.pnl)).toFixed(2),
  avgLoss: +avg(losses.map((r) => r.pnl)).toFixed(2),
  medianWin: +med(wins.map((r) => r.pnl)).toFixed(2),
  medianLoss: +med(losses.map((r) => r.pnl)).toFixed(2),
  largestLoss: +Math.min(...rows.map((r) => r.pnl)).toFixed(2),
  largestWin: +Math.max(...rows.map((r) => r.pnl)).toFixed(2),
  expectancyPerPosition: +(sum(rows.map((r) => r.pnl)) / rows.length).toFixed(2),
  holdMin: { median: +med(rows.map((r) => r.holdMin)).toFixed(1), p10: +quant(rows.map((r) => r.holdMin), 0.1).toFixed(1), p90: +quant(rows.map((r) => r.holdMin), 0.9).toFixed(1), max: +Math.max(...rows.map((r) => r.holdMin)).toFixed(0) },
  notional: { median: +med(rows.map((r) => r.notional)).toFixed(0), p90: +quant(rows.map((r) => r.notional), 0.9).toFixed(0), max: +Math.max(...rows.map((r) => r.notional)).toFixed(0) },
  leverage: { median: +med(rows.map((r) => r.leverage)), max: +Math.max(...rows.map((r) => r.leverage)) },
  roi: { median: pct(med(rows.map((r) => r.roi))), p90: pct(quant(rows.map((r) => r.roi), 0.9)), min: pct(Math.min(...rows.map((r) => r.roi))) },
  side: { long: rows.filter((r) => r.side === 'Long').length, short: rows.filter((r) => r.side === 'Short').length },
  maxConcurrentPositions: maxConc,
  maxDrawdownUsdt: +dd.toFixed(2),
  maxDrawdownAt: ddAt ? new Date(ddAt).toISOString() : null,
  monthlyPnl: Object.fromEntries([...byMonth.entries()].sort()),
  topSymbols: [...bySymbol.entries()].sort((a, b) => b[1].pnl - a[1].pnl).slice(0, 12).map(([s, v]) => ({ symbol: s, n: v.n, pnl: +v.pnl.toFixed(2), notional: +v.notional.toFixed(0) })),
  split: {
    tradfi: { n: tradfi.length, pnl: +sum(tradfi.map((r) => r.pnl)).toFixed(2), win: +(tradfi.filter((r) => r.pnl > 0).length / Math.max(1, tradfi.length)).toFixed(3), holdMed: +med(tradfi.map((r) => r.holdMin)).toFixed(1) },
    crypto: { n: crypto.length, pnl: +sum(crypto.map((r) => r.pnl)).toFixed(2), win: +(crypto.filter((r) => r.pnl > 0).length / Math.max(1, crypto.length)).toFixed(3), holdMed: +med(crypto.map((r) => r.holdMin)).toFixed(1) },
  },
};

fs.mkdirSync('research/backtest/out', { recursive: true });
fs.writeFileSync('research/backtest/out/trader-positions.json', JSON.stringify(rows, null, 0));
fs.writeFileSync('research/backtest/out/trader-profile.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
