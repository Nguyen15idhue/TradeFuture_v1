// Full-universe 8-gate scan: all USDT perps with 24h quote volume >= MIN_QV.
// Uses CLOSED bars only (the forming candle is dropped).
import fs from 'node:fs';

const BASE = 'https://demo-fapi.binance.com';
const MIN_QV = Number(process.env.MIN_QV || 30_000_000);
const RISK_USDT = Number(process.env.RISK_USDT || 24.2);
const CONC = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const j = async (u, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(BASE + u, { signal: AbortSignal.timeout(20000) });
    if (r.status === 429 || r.status === 418) { await sleep(2000 * (i + 1)); continue; }
    const t = await r.text();
    try { return JSON.parse(t); } catch { return t; }
  }
  return null;
};
const ema = (v, p) => { if (v.length < p) return null; const k = 2 / (p + 1); let e = v.slice(0, p).reduce((a, b) => a + b, 0) / p; for (let i = p; i < v.length; i++) e = v[i] * k + e * (1 - k); return e; };
const atr = (b, p = 14) => { if (b.length < p + 1) return null; const t = []; for (let i = 1; i < b.length; i++) t.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c))); return t.slice(-p).reduce((a, x) => a + x, 0) / p; };
const parse = (r) => r.map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5], qv: +x[7], tbq: +x[10] }));

const [ex, t24] = await Promise.all([j('/fapi/v1/exchangeInfo'), j('/fapi/v1/ticker/24hr')]);
const tmap = new Map(t24.map((t) => [t.symbol, t]));
const now = Date.now();
const universe = ex.symbols
  .filter((s) => ['PERPETUAL', 'TRADIFI_PERPETUAL'].includes(s.contractType) && s.status === 'TRADING' && s.quoteAsset === 'USDT')
  .filter((s) => s.onboardDate && now - s.onboardDate >= 30 * 86400000)
  .map((s) => ({ symbol: s.symbol, type: s.contractType, qv: +(tmap.get(s.symbol)?.quoteVolume || 0) }))
  .filter((s) => s.qv >= MIN_QV)
  .sort((a, b) => b.qv - a.qv);
console.log(`UNIVERSE=${universe.length} MIN_QV=${MIN_QV / 1e6}M`);

// market context
const btc1h = parse(await j('/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=30'));
const eth1h = parse(await j('/fapi/v1/klines?symbol=ETHUSDT&interval=1h&limit=30'));
const btcChg = (btc1h.at(-2).c / btc1h.at(-5).c - 1) * 100;
const ethChg = (eth1h.at(-2).c / eth1h.at(-5).c - 1) * 100;
const hour = new Date().getUTCHours() + new Date().getUTCMinutes() / 60;
const usSession = hour >= 14.5 && hour <= 21;

async function stage1(s) {
  const [k4, k1, k15, book] = await Promise.all([
    j(`/fapi/v1/klines?symbol=${s.symbol}&interval=4h&limit=120`),
    j(`/fapi/v1/klines?symbol=${s.symbol}&interval=1h&limit=120`),
    j(`/fapi/v1/klines?symbol=${s.symbol}&interval=15m&limit=120`),
    j(`/fapi/v1/ticker/bookTicker?symbol=${s.symbol}`),
  ]);
  if (!Array.isArray(k4) || !Array.isArray(k1) || !Array.isArray(k15)) return { symbol: s.symbol, error: 'data' };
  const c4 = parse(k4).slice(0, -1), c1 = parse(k1).slice(0, -1), c15 = parse(k15).slice(0, -1);
  if (c4.length < 60 || c1.length < 60 || c15.length < 60) return { symbol: s.symbol, error: 'short_history' };
  const bid = +book.bidPrice, ask = +book.askPrice;
  if (!(bid > 0 && ask > 0)) return { symbol: s.symbol, error: 'no_book' };
  const price = (bid + ask) / 2;

  const e20_4 = ema(c4.map((x) => x.c), 20), e50_4 = ema(c4.map((x) => x.c), 50);
  const e20_1 = ema(c1.map((x) => x.c), 20), e50_1 = ema(c1.map((x) => x.c), 50);
  const a4 = atr(c4), a1 = atr(c1), a15 = atr(c15);
  const t4 = price > e20_4 && e20_4 > e50_4 ? 1 : price < e20_4 && e20_4 < e50_4 ? -1 : 0;
  const t1 = price > e20_1 && e20_1 > e50_1 ? 1 : price < e20_1 && e20_1 < e50_1 ? -1 : 0;
  const dir = t4 !== 0 && t4 === t1 ? t4 : 0;
  if (!dir) return { symbol: s.symbol, type: s.type, dir: 'NONE', t4, t1, price, pass: 0 };

  const long = dir === 1;
  const hh20 = Math.max(...c1.slice(-20).map((x) => x.h));
  const ll20 = Math.min(...c1.slice(-20).map((x) => x.l));
  const pos = (price - ll20) / (hh20 - ll20);
  const b15 = c15.at(-1);
  const swing = long ? Math.min(...c15.slice(-6).map((x) => x.l)) : Math.max(...c15.slice(-6).map((x) => x.h));
  const sl = long ? swing - 0.3 * a15 : swing + 0.3 * a15;
  const dist = Math.abs(price - sl);
  const distPct = dist / price;
  const feeR = (s.type === 'TRADIFI_PERPETUAL' ? 0.0012 : 0.0009) / distPct;

  const g = {};
  g.g1_trend = true;
  g.g2_location = long ? (pos <= 0.65 || price > hh20) : (pos >= 0.35 || price < ll20);
  g.g3_magnet = long ? sl < e20_4 - 0.3 * a4 : sl > e20_4 + 0.3 * a4;
  const body = b15.c - b15.o, rng = (b15.h - b15.l) || 1;
  g.g4_trigger = long ? body > 0 && (b15.c - b15.l) / rng > 0.5 : body < 0 && (b15.h - b15.c) / rng > 0.5;
  g.g6_corr = long ? btcChg > -0.3 && ethChg > -0.3 : btcChg < 0.3 && ethChg < 0.3;
  g.g7_cost = feeR < 0.12;
  g.g8_rr = distPct >= 0.004 && distPct <= 0.02;
  g.session = s.type === 'TRADIFI_PERPETUAL' ? usSession : true;

  return {
    symbol: s.symbol, type: s.type, dir: long ? 'LONG' : 'SHORT', price,
    t4, t1, pos: +pos.toFixed(2), dist4: +((price - e20_4) / a4).toFixed(2),
    entry: long ? ask : bid, sl: +sl.toFixed(8), distPct: +(distPct * 100).toFixed(2), feeR: +feeR.toFixed(3),
    tp1: +(price + dir * dist).toFixed(8), tp2: +(price + dir * 1.5 * dist).toFixed(8),
    flow15: +(b15.tbq / b15.qv * 100).toFixed(1),
    gates: g, stage: 1,
  };
}

const results = [];
for (let i = 0; i < universe.length; i += CONC) {
  const batch = universe.slice(i, i + CONC);
  const out = await Promise.all(batch.map((s) => stage1(s).catch((e) => ({ symbol: s.symbol, error: e.message }))));
  results.push(...out);
  if (i % 40 === 0) console.log(`...${i}/${universe.length}`);
  await sleep(60);
}

// stage 2: only candidates with g1 (dir != 0) and g2..g4 pass
const cand = results.filter((r) => r.dir && r.dir !== 'NONE' && r.gates && r.gates.g2_location && r.gates.g3_magnet && r.gates.g4_trigger);
console.log(`STAGE1_TREND=${results.filter((r) => r.dir && r.dir !== 'NONE').length} STAGE2=${cand.length}`);

for (const c of cand) {
  const k1m = await j(`/fapi/v1/klines?symbol=${c.symbol}&interval=1m&limit=30`);
  if (!Array.isArray(k1m)) { c.gates.g5_flow = false; continue; }
  const m = parse(k1m).slice(0, -1);
  const delta = m.slice(-15).reduce((a, x) => a + x.tbq - (x.qv - x.tbq), 0);
  const long = c.dir === 'LONG';
  c.delta1m = +(delta / 1000).toFixed(0);
  c.gates.g5_flow = long ? c.flow15 >= 55 && delta >= 0 : c.flow15 <= 45 && delta <= 0;
  c.stage = 2;
  await sleep(60);
}

for (const r of results) {
  if (!r.gates) { r.pass = 0; continue; }
  const keys = ['g1_trend', 'g2_location', 'g3_magnet', 'g4_trigger', 'g6_corr', 'g7_cost', 'g8_rr'];
  const base = keys.filter((k) => r.gates[k]).length;
  const flow = r.gates.g5_flow === undefined ? 0 : r.gates.g5_flow ? 1 : 0;
  r.pass = base + flow;
  r.full = r.pass === 8 && r.gates.session;
}

results.sort((a, b) => (b.full ? 1 : 0) - (a.full ? 1 : 0) || (b.pass || 0) - (a.pass || 0) || (a.feeR || 9) - (b.feeR || 9));

const summary = {
  at: new Date().toISOString(),
  universe: universe.length,
  minQv: MIN_QV,
  btcChg1h: +btcChg.toFixed(2),
  ethChg1h: +ethChg.toFixed(2),
  usSession,
  full: results.filter((r) => r.full).length,
  trend: results.filter((r) => r.dir && r.dir !== 'NONE').length,
  top: results.slice(0, 25),
};
fs.writeFileSync('research/backtest/out/gate-scan-all.json', JSON.stringify({ ...summary, all: results }, null, 2));
console.log('\nCTX=' + JSON.stringify({ at: summary.at, universe: summary.universe, btcChg: summary.btcChg1h, ethChg: summary.ethChg1h, usSession }));
console.log('FULL_PASS=' + summary.full + ' TREND_ALIGNED=' + summary.trend);
for (const r of results.slice(0, 20)) {
  console.log(JSON.stringify({
    s: r.symbol, type: r.type, dir: r.dir, pass: r.pass, full: r.full,
    pos: r.pos, dist4: r.dist4, distPct: r.distPct, feeR: r.feeR, flow15: r.flow15, delta1m: r.delta1m,
    fails: r.gates ? Object.entries(r.gates).filter(([, v]) => v === false).map(([k]) => k) : [],
  }));
}
