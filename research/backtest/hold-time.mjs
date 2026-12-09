// How long to hold: (a) the profiled trader's own hold-time vs outcome,
// (b) first-touch probabilities for the same setup as the live BNB short.
import fs from 'node:fs';
import path from 'node:path';
import {
  PROD, getJson, load15m, aggregate, buildIndicators, detect, flowAllows,
} from './lib/engine.mjs';

const DAYS = 240;
const HOURS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 36, 48];
const OUT = path.resolve('research/backtest/out');

// ---------- (a) trader's own hold time vs outcome ----------
const trader = JSON.parse(fs.readFileSync(path.join(OUT, 'trader-positions.json'), 'utf8'));
const buckets = [
  { label: '<1h', lo: 0, hi: 60 },
  { label: '1-4h', lo: 60, hi: 240 },
  { label: '4-8h', lo: 240, hi: 480 },
  { label: '8-24h', lo: 480, hi: 1440 },
  { label: '>24h', lo: 1440, hi: Infinity },
];
const traderRows = buckets.map((b) => {
  const rs = trader.filter((t) => t.holdMin >= b.lo && t.holdMin < b.hi);
  const w = rs.filter((t) => t.pnl > 0);
  return {
    bucket: b.label,
    n: rs.length,
    win: rs.length ? +(w.length / rs.length * 100).toFixed(1) : null,
    pnl: +rs.reduce((a, t) => a + t.pnl, 0).toFixed(2),
    avg: rs.length ? +(rs.reduce((a, t) => a + t.pnl, 0) / rs.length).toFixed(2) : null,
  };
});
const wins = trader.filter((t) => t.pnl > 0);
const losses = trader.filter((t) => t.pnl <= 0);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// ---------- (b) same setup: crypto 1h SHORT, 4h down, flow sells ----------
async function universe() {
  const [ex, t24] = await Promise.all([getJson(`${PROD}/fapi/v1/exchangeInfo`), getJson(`${PROD}/fapi/v1/ticker/24hr`)]);
  const qv = new Map(t24.map((t) => [t.symbol, +t.quoteVolume || 0]));
  const now = Date.now();
  return ex.symbols
    .filter((s) => s.contractType === 'PERPETUAL' && s.status === 'TRADING' && s.quoteAsset === 'USDT')
    .filter((s) => s.onboardDate && now - s.onboardDate >= 400 * 86400000)
    .map((s) => ({ symbol: s.symbol, qv: qv.get(s.symbol) || 0 }))
    .filter((s) => s.qv > 0)
    .sort((a, b) => b.qv - a.qv)
    .slice(0, 18)
    .map((s) => s.symbol);
}

const FEE = 0.0005;
const SLIP = 0.0002;
const TP1R = 1;
const TP2R = 2;

// Custom replay so we can record first-touch times.
function replay(bars, sig, T) {
  const entryIdx = sig.i + 1;
  if (entryIdx >= bars.length) return null;
  const side = sig.side;
  const entry = bars[entryIdx].o * (1 + side * SLIP);
  const d = Math.abs(entry - sig.sl);
  if (!(d > 0) || d / entry > 0.2) return null;
  const tp1 = entry + side * TP1R * d;
  const tp2 = entry + side * TP2R * d;
  let stop = sig.sl;
  let half = false;
  let gross = 0;
  let tp1Bar = null;
  let slBar = null;
  let reason = 'time';
  let exitIdx = Math.min(bars.length - 1, entryIdx + T);
  const last = exitIdx;

  for (let j = entryIdx; j <= last; j++) {
    const b = bars[j];
    const hitStop = side === 1 ? b.l <= stop : b.h >= stop;
    if (hitStop) {
      gross += (half ? 0.5 : 1) * ((side === 1 ? stop - entry : entry - stop) / d);
      exitIdx = j;
      reason = half ? 'be' : 'sl';
      if (!half) slBar = j - entryIdx;
      break;
    }
    if (!half && (side === 1 ? b.h >= tp1 : b.l <= tp1)) {
      gross += 0.5 * ((side === 1 ? tp1 - entry : entry - tp1) / d);
      half = true;
      stop = entry;
      tp1Bar = j - entryIdx;
    }
    if (half && (side === 1 ? b.h >= tp2 : b.l <= tp2)) {
      gross += 0.5 * ((side === 1 ? tp2 - entry : entry - tp2) / d);
      exitIdx = j;
      reason = 'tp2';
      break;
    }
  }
  if (reason === 'time') {
    const b = bars[last];
    gross += (half ? 0.5 : 1) * ((side === 1 ? b.c - entry : entry - b.c) / d);
    exitIdx = last;
  }
  const feeR = 2 * FEE * (entry / d);
  return { r: gross - feeR, reason, tp1Bar, slBar, barsHeld: exitIdx - entryIdx + 1 };
}

const base = [];
for (const symbol of await universe()) {
  const bars15 = await load15m(symbol, DAYS);
  if (bars15.length < 12000) continue;
  const bars = aggregate(bars15, 3600000);
  const bars4h = aggregate(bars15, 4 * 3600000);
  const ind = buildIndicators(bars, bars4h, 4 * 3600000);
  const sigs = detect('TREND_PULLBACK', bars, ind)
    .filter((s) => s.side === -1 && flowAllows('avg3', -1, ind.flow1[s.i], ind.flow3[s.i]));
  // fixed trade set: non-overlap using the longest horizon
  let lastExit = -1;
  for (const s of sigs) {
    if (s.i <= lastExit) continue;
    const t = replay(bars, s, 48);
    if (!t) continue;
    lastExit = s.i + 1 + t.barsHeld - 1;
    base.push({ bars, sig: s });
  }
}
console.log('BASE_TRADES', base.length);

const curve = HOURS.map((T) => {
  const rows = base.map(({ bars, sig }) => replay(bars, sig, T)).filter(Boolean);
  const n = rows.length;
  const win = rows.filter((r) => r.r > 0).length / n;
  const avgR = rows.reduce((a, r) => a + r.r, 0) / n;
  const tp2 = rows.filter((r) => r.reason === 'tp2').length / n;
  const be = rows.filter((r) => r.reason === 'be').length / n;
  const sl = rows.filter((r) => r.reason === 'sl').length / n;
  const time = rows.filter((r) => r.reason === 'time').length / n;
  // P(TP1 touched before SL) within T
  const tp1First = rows.filter((r) => r.tp1Bar != null && (r.slBar == null || r.tp1Bar < r.slBar)).length / n;
  const tp1Bars = rows.filter((r) => r.tp1Bar != null).map((r) => r.tp1Bar);
  const medTp1 = tp1Bars.length ? [...tp1Bars].sort((a, b) => a - b)[Math.floor(tp1Bars.length / 2)] : null;
  return {
    holdH: T, n, winPct: +(win * 100).toFixed(1), avgR: +avgR.toFixed(3),
    tp1FirstPct: +(tp1First * 100).toFixed(1), tp2Pct: +(tp2 * 100).toFixed(1),
    bePct: +(be * 100).toFixed(1), slPct: +(sl * 100).toFixed(1), timePct: +(time * 100).toFixed(1),
    medianTp1H: medTp1,
  };
});

const out = {
  at: new Date().toISOString(),
  setup: 'crypto 1h SHORT, 4h downtrend, pullback EMA20, taker 3-bar sell >=55%, SL above swing, TP1 1R (40%), TP2 2R (60%)',
  traderHold: {
    medianWinMin: +med(wins.map((t) => t.holdMin)).toFixed(0),
    medianLossMin: +med(losses.map((t) => t.holdMin)).toFixed(0),
    buckets: traderRows,
  },
  curve,
};

// Conditional on the trade's P&L at 3h: is cutting losers at 3h better than holding?
const at3 = base.map(({ bars, sig }) => ({ r3: replay(bars, sig, 3).r, fin: replay(bars, sig, 48).r }));
const grp = (pred) => {
  const rs = at3.filter(pred);
  if (!rs.length) return null;
  return {
    n: rs.length,
    finalAvgR: +(rs.reduce((a, x) => a + x.fin, 0) / rs.length).toFixed(3),
    finalWin: +(rs.filter((x) => x.fin > 0).length / rs.length * 100).toFixed(1),
    avgR3: +(rs.reduce((a, x) => a + x.r3, 0) / rs.length).toFixed(3),
  };
};
out.conditionalAt3h = {
  positive: grp((x) => x.r3 > 0),
  negative: grp((x) => x.r3 <= 0),
  note: 'final = hold up to 48h; negative group shows what holding a losing trade is worth',
};
fs.writeFileSync(path.join(OUT, 'hold-time.json'), JSON.stringify(out, null, 2));

console.log('\nTRADER_HOLD');
console.log(JSON.stringify(out.traderHold, null, 1));
console.log('\nCURVE');
console.log('| Hold max | N | Win% | avgR | P(TP1 truoc SL) | TP2% | BE% | SL% | Time% | Median TP1 (h) |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of curve) {
  console.log(`| ${r.holdH}h | ${r.n} | ${r.winPct}% | ${r.avgR} | ${r.tp1FirstPct}% | ${r.tp2Pct}% | ${r.bePct}% | ${r.slPct}% | ${r.timePct}% | ${r.medianTp1H ?? ''} |`);
}
