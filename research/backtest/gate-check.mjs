// 8-gate entry check for a ~2h hold. Any red gate => NO_TRADE.
import fs from 'node:fs';

const BASE = 'https://demo-fapi.binance.com';
const RISK_PCT = 0.005;
const j = async (u) => (await fetch(BASE + u, { signal: AbortSignal.timeout(20000) })).json();
const ema = (v, p) => { if (v.length < p) return null; const k = 2 / (p + 1); let e = v.slice(0, p).reduce((a, b) => a + b, 0) / p; for (let i = p; i < v.length; i++) e = v[i] * k + e * (1 - k); return e; };
const atr = (b, p = 14) => { const t = []; for (let i = 1; i < b.length; i++) t.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c))); return t.slice(-p).reduce((a, x) => a + x, 0) / p; };
const parse = (r) => r.map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5], qv: +x[7], tbq: +x[10] }));

const [ex, t24] = await Promise.all([j('/fapi/v1/exchangeInfo'), j('/fapi/v1/ticker/24hr')]);
const qv = new Map(t24.map((t) => [t.symbol, +t.quoteVolume || 0]));
const now = Date.now();
const universe = ex.symbols
  .filter((s) => s.contractType === 'PERPETUAL' && s.status === 'TRADING' && s.quoteAsset === 'USDT')
  .filter((s) => s.onboardDate && now - s.onboardDate >= 400 * 86400000)
  .map((s) => ({ symbol: s.symbol, qv: qv.get(s.symbol) || 0 }))
  .filter((s) => s.qv > 0)
  .sort((a, b) => b.qv - a.qv)
  .slice(0, 26)
  .map((s) => s.symbol);

// market context for correlation gate
const btc1h = parse(await j('/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=30'));
const eth1h = parse(await j('/fapi/v1/klines?symbol=ETHUSDT&interval=1h&limit=30'));
const btcChg = (btc1h.at(-1).c / btc1h.at(-4).c - 1) * 100;
const ethChg = (eth1h.at(-1).c / eth1h.at(-4).c - 1) * 100;

const rows = [];
for (const s of universe) {
  try {
    const [k4, k1, k15, k1m, book, t] = await Promise.all([
      j(`/fapi/v1/klines?symbol=${s}&interval=4h&limit=120`),
      j(`/fapi/v1/klines?symbol=${s}&interval=1h&limit=120`),
      j(`/fapi/v1/klines?symbol=${s}&interval=15m&limit=120`),
      j(`/fapi/v1/klines?symbol=${s}&interval=1m&limit=30`),
      j(`/fapi/v1/ticker/bookTicker?symbol=${s}`),
      j(`/fapi/v1/ticker/24hr?symbol=${s}`),
    ]);
    const c4 = parse(k4), c1 = parse(k1), c15 = parse(k15), c1m = parse(k1m);
    const e20_4 = ema(c4.map((x) => x.c), 20), e50_4 = ema(c4.map((x) => x.c), 50);
    const e20_1 = ema(c1.map((x) => x.c), 20), e50_1 = ema(c1.map((x) => x.c), 50);
    const a4 = atr(c4), a1 = atr(c1), a15 = atr(c15);
    const last = c1.at(-1).c;
    const t4 = last > e20_4 && e20_4 > e50_4 ? 1 : last < e20_4 && e20_4 < e50_4 ? -1 : 0;
    const t1 = last > e20_1 && e20_1 > e50_1 ? 1 : last < e20_1 && e20_1 < e50_1 ? -1 : 0;

    const hh20 = Math.max(...c1.slice(-21, -1).map((x) => x.h));
    const ll20 = Math.min(...c1.slice(-21, -1).map((x) => x.l));
    const pos = (last - ll20) / (hh20 - ll20);
    const dist4 = (last - e20_4) / a4;

    const b15 = c15.at(-1); // last CLOSED 15m bar
    const flow15 = b15.tbq / b15.qv;
    const delta1m = c1m.slice(-15).reduce((a, x) => a + x.tbq - (x.qv - x.tbq), 0);
    const bid = +book.bidPrice, ask = +book.askPrice;
    const spread = (ask - bid) / ((ask + bid) / 2) * 100;

    let dir = t4 !== 0 && t4 === t1 ? t4 : 0;
    const gates = {};
    gates.g1_trend = dir !== 0 ? 'PASS' : 'FAIL';
    if (!dir) { rows.push({ symbol: s, dir: 'NONE', gates, t4, t1, pos: +pos.toFixed(2), dist4: +dist4.toFixed(2) }); continue; }

    const long = dir === 1;
    // gate 2: location (not chasing)
    gates.g2_location = long ? (pos <= 0.65 || last > hh20 ? 'PASS' : 'FAIL') : (pos >= 0.35 || last < ll20 ? 'PASS' : 'FAIL');
    // gate 3: SL must sit beyond the 4h EMA20 magnet
    const swing = long ? Math.min(...c15.slice(-6).map((x) => x.l)) : Math.max(...c15.slice(-6).map((x) => x.h));
    const slStruct = long ? swing - 0.3 * a15 : swing + 0.3 * a15;
    const magnetOk = long ? slStruct < e20_4 - 0.3 * a4 : slStruct > e20_4 + 0.3 * a4;
    gates.g3_magnet = magnetOk ? 'PASS' : 'FAIL';
    // gate 4: closed trigger bar
    const body = b15.c - b15.o;
    const rng = b15.h - b15.l || 1;
    const trig = long ? body > 0 && (b15.c - b15.l) / rng > 0.5 : body < 0 && (b15.h - b15.c) / rng > 0.5;
    gates.g4_trigger = trig ? 'PASS' : 'FAIL';
    // gate 5: latest closed flow + 1m delta
    gates.g5_flow = (long ? flow15 >= 0.55 && delta1m >= 0 : flow15 <= 0.45 && delta1m <= 0) ? 'PASS' : 'FAIL';
    // gate 6: correlation
    gates.g6_corr = (long ? btcChg > -0.3 && ethChg > -0.3 : btcChg < 0.3 && ethChg < 0.3) ? 'PASS' : 'FAIL';
    // gate 7: cost
    const entry = long ? ask : bid;
    const dist = Math.abs(entry - slStruct);
    const distPct = dist / entry;
    const feeR = (0.0002 * 2 + 0.0005) / distPct;
    gates.g7_cost = feeR < 0.12 ? 'PASS' : 'FAIL';
    // gate 8: R:R and stop sanity
    gates.g8_rr = (distPct >= 0.004 && distPct <= 0.02) ? 'PASS' : 'FAIL';

    const passes = Object.values(gates).filter((v) => v === 'PASS').length;
    rows.push({
      symbol: s, dir: long ? 'LONG' : 'SHORT', passes, gates,
      last, entry, sl: +slStruct.toFixed(6), distPct: +(distPct * 100).toFixed(2), feeR: +feeR.toFixed(3),
      tp1: +(entry + dir * dist).toFixed(6), tp2: +(entry + dir * 1.5 * dist).toFixed(6),
      pos: +pos.toFixed(2), dist4: +dist4.toFixed(2), flow15: +(flow15 * 100).toFixed(1),
      delta1m: +(delta1m / 1000).toFixed(0), spread: +spread.toFixed(3), chg24: +t.priceChangePercent,
    });
  } catch (e) { rows.push({ symbol: s, error: e.message }); }
}

rows.sort((a, b) => (b.passes || 0) - (a.passes || 0) || (a.feeR || 9) - (b.feeR || 9));
fs.writeFileSync('research/backtest/out/gate-check.json', JSON.stringify({ at: new Date().toISOString(), btcChg: +btcChg.toFixed(2), ethChg: +ethChg.toFixed(2), rows }, null, 2));
console.log('CTX=' + JSON.stringify({ at: new Date().toISOString(), btcChg1h: +btcChg.toFixed(2), ethChg1h: +ethChg.toFixed(2) }));
for (const r of rows.slice(0, 12)) console.log(JSON.stringify(r));
