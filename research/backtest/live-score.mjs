// Live opportunity scoring in the style of the profiled lead trader.
// Outputs ranked candidates with entry/SL/TP and sizing for a fixed risk.
import fs from 'node:fs';

const BASE = 'https://demo-fapi.binance.com';
const RISK_USDT = Number(process.env.RISK_USDT || 48.5); // ~1% of 4,855
const LEVERAGE = 5;
const FAMILIAR = new Set(['ZECUSDT', 'BTCUSDT', 'ETHUSDT', 'ANTUSDT', 'PORTALUSDT', 'SOXSUSDT', 'SOXLUSDT', 'SNDKUSDT', 'KORUUSDT', 'MUUSDT', 'NVDAUSDT', 'XAUUSDT', 'SPCXUSDT', 'SKHYNIXUSDT', 'SKHYUSDT', 'CLUSDT', 'BZUSDT']);
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ZECUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ANTUSDT', 'PORTALUSDT', 'NVDAUSDT', 'MUUSDT', 'SNDKUSDT', 'SOXSUSDT', 'KORUUSDT', 'XAUUSDT', 'SPCXUSDT'];

const j = async (u) => (await fetch(BASE + u, { signal: AbortSignal.timeout(20000) })).json();
const ema = (v, p) => { if (v.length < p) return null; const k = 2 / (p + 1); let e = v.slice(0, p).reduce((a, b) => a + b, 0) / p; for (let i = p; i < v.length; i++) e = v[i] * k + e * (1 - k); return e; };
const atr = (b, p = 14) => { const tr = []; for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c))); return tr.slice(-p).reduce((a, x) => a + x, 0) / p; };
const parse = (r) => r.map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5], qv: +x[7], tbq: +x[10] }));

const rows = [];
for (const s of SYMBOLS) {
  try {
    const [k4, k1, k15, t24, book, prem, ex] = await Promise.all([
      j(`/fapi/v1/klines?symbol=${s}&interval=4h&limit=120`),
      j(`/fapi/v1/klines?symbol=${s}&interval=1h&limit=120`),
      j(`/fapi/v1/klines?symbol=${s}&interval=15m&limit=120`),
      j(`/fapi/v1/ticker/24hr?symbol=${s}`),
      j(`/fapi/v1/ticker/bookTicker?symbol=${s}`),
      j(`/fapi/v1/premiumIndex?symbol=${s}`),
      j(`/fapi/v1/exchangeInfo`).catch(() => null),
    ]);
    const c4 = parse(k4), c1 = parse(k1), c15 = parse(k15);
    const cl4 = c4.map((x) => x.c), cl1 = c1.map((x) => x.c);
    const e20_4 = ema(cl4, 20), e50_4 = ema(cl4, 50);
    const e20_1 = ema(cl1, 20), e50_1 = ema(cl1, 50);
    const a1 = atr(c1), a15 = atr(c15);
    const last = c1.at(-1).c;
    const trend4 = last > e20_4 && e20_4 > e50_4 ? 1 : last < e20_4 && e20_4 < e50_4 ? -1 : 0;
    const trend1 = last > e20_1 && e20_1 > e50_1 ? 1 : last < e20_1 && e20_1 < e50_1 ? -1 : 0;
    const distEma1 = Math.abs(last - e20_1) / a1;
    const flow3 = c15.slice(-3).reduce((a, x) => a + x.tbq, 0) / Math.max(1, c15.slice(-3).reduce((a, x) => a + x.qv, 0));
    const bid = +book.bidPrice, ask = +book.askPrice;
    const spreadPct = (ask - bid) / ((ask + bid) / 2) * 100;
    const hour = new Date().getUTCHours();
    const sessionScore = hour >= 7 && hour < 16 ? 15 : 8;

    // choose direction: 4h first, else 1h; never against 4h
    let side = trend4 !== 0 ? trend4 : trend1;
    if (trend4 !== 0 && trend1 !== 0 && trend4 !== trend1) side = 0;
    if (!side) { rows.push({ symbol: s, side: 0, reason: 'mixed regime', trend4, trend1 }); continue; }

    // location: pullback, not extended
    let locScore = distEma1 <= 1.0 ? 20 : distEma1 <= 1.8 ? 10 : 0;
    // flow
    const f = side === 1 ? flow3 : 1 - flow3;
    const flowScore = f >= 0.58 ? 20 : f >= 0.55 ? 15 : f >= 0.52 ? 8 : 0;
    const spreadScore = spreadPct < 0.02 ? 10 : spreadPct < 0.05 ? 7 : spreadPct < 0.1 ? 4 : 0;
    const famScore = FAMILIAR.has(s) ? 15 : 5;

    // stop: recent 15m swing +/- 0.3 ATR
    const swing = side === 1 ? Math.min(...c15.slice(-6).map((x) => x.l)) : Math.max(...c15.slice(-6).map((x) => x.h));
    const sl = side === 1 ? swing - 0.3 * a15 : swing + 0.3 * a15;
    const entry = side === 1 ? Math.min(bid, e20_1) : Math.max(ask, e20_1);
    const dist = Math.abs(entry - sl);
    const distPct = dist / entry;
    if (distPct < 0.003 || distPct > 0.03) { rows.push({ symbol: s, side, reason: `stop width ${(distPct * 100).toFixed(2)}%`, trend4, trend1 }); continue; }
    const qty = RISK_USDT / dist;
    const notional = qty * entry;
    const margin = notional / LEVERAGE;
    const feeR = (0.0002 * 2 + 0.0005) / distPct;
    const score = (trend4 !== 0 ? 20 : 10) + locScore + flowScore + sessionScore + spreadScore + famScore;

    rows.push({
      symbol: s, side: side === 1 ? 'LONG' : 'SHORT', score, trend4, trend1,
      last, entry: +entry.toFixed(6), sl: +sl.toFixed(6),
      tp1: +(entry + side * dist).toFixed(6), tp2: +(entry + side * 2.5 * dist).toFixed(6),
      distPct: +(distPct * 100).toFixed(2), qty: +qty.toFixed(2), notional: +notional.toFixed(0), margin: +margin.toFixed(0),
      feeR: +feeR.toFixed(2), flow3: +(f * 100).toFixed(1), spreadPct: +spreadPct.toFixed(3),
      chg24: +t24.priceChangePercent, funding: +(+prem.lastFundingRate * 100).toFixed(4), atr1hPct: +(a1 / last * 100).toFixed(2),
    });
  } catch (e) {
    rows.push({ symbol: s, error: e.message });
  }
}
rows.sort((a, b) => (b.score || 0) - (a.score || 0));
fs.writeFileSync('research/backtest/out/live-score.json', JSON.stringify({ at: new Date().toISOString(), risk: RISK_USDT, rows }, null, 2));
console.log(JSON.stringify({ at: new Date().toISOString(), rows }, null, 1));
