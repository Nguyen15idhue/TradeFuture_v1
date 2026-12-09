// Backtest engine for perpetual-futures entry methods.
// Design goals: no look-ahead, conservative intrabar assumptions, real costs.
import fs from 'node:fs';
import path from 'node:path';

export const PROD = 'https://fapi.binance.com';
const DATA_DIR = path.resolve('research/backtest/data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function getJson(url, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (res.status === 429 || res.status === 418) {
        await sleep(1500 * (i + 1));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(400 * (i + 1));
    }
  }
  throw new Error(`fetch failed ${url}: ${lastErr?.message}`);
}

const STEP = { '15m': 900000, '1h': 3600000 };

export async function fetchKlines(symbol, interval, startMs, endMs) {
  const out = [];
  let from = startMs;
  for (let guard = 0; guard < 60; guard++) {
    const url = `${PROD}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${from}&endTime=${endMs}&limit=1500`;
    const rows = await getJson(url);
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) {
      out.push({
        t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4],
        v: +r[5], qv: +r[7], n: +r[8], tbb: +r[9], tbq: +r[10],
      });
    }
    const lastT = rows[rows.length - 1][0];
    if (lastT <= from) break;
    from = lastT + STEP[interval];
    if (rows.length < 1500) break;
    await sleep(40);
  }
  const map = new Map(out.map((b) => [b.t, b]));
  return [...map.values()].sort((a, b) => a.t - b.t);
}

// Cache 15m bars per symbol; refresh if older than 12h.
export async function load15m(symbol, days = 240) {
  const file = path.join(DATA_DIR, `${symbol}.json`);
  const now = Date.now();
  if (fs.existsSync(file)) {
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cached.savedAt > now - 12 * 3600000 && Array.isArray(cached.bars) && cached.bars.length > 100 && (cached.days ?? 0) >= days) {
        return cached.bars;
      }
    } catch { /* refetch */ }
  }
  const bars = await fetchKlines(symbol, '15m', now - days * 86400000, now);
  fs.writeFileSync(file, JSON.stringify({ savedAt: now, days, bars }));
  return bars;
}

export function aggregate(bars, ms) {
  const out = [];
  let cur = null;
  for (const b of bars) {
    const k = Math.floor(b.t / ms) * ms;
    if (!cur || cur.t !== k) {
      if (cur) out.push(cur);
      cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, qv: b.qv, n: b.n, tbb: b.tbb, tbq: b.tbq };
    } else {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
      cur.v += b.v; cur.qv += b.qv; cur.n += b.n;
      cur.tbb += b.tbb; cur.tbq += b.tbq;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function ema(values, p) {
  const out = new Array(values.length).fill(null);
  if (values.length < p) return out;
  let e = 0;
  for (let i = 0; i < p; i++) e += values[i];
  e /= p;
  out[p - 1] = e;
  const k = 2 / (p + 1);
  for (let i = p; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

export function atr(bars, p = 14) {
  const out = new Array(bars.length).fill(null);
  let sum = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - bars[i - 1].c),
      Math.abs(bars[i].l - bars[i - 1].c),
    );
    if (i <= p) {
      sum += tr;
      if (i === p) out[i] = sum / p;
    } else {
      out[i] = (out[i - 1] * (p - 1) + tr) / p;
    }
  }
  return out;
}

// Rolling max/min of the n bars strictly before i (no look-ahead).
export function donchian(bars, n) {
  const hh = new Array(bars.length).fill(null);
  const ll = new Array(bars.length).fill(null);
  for (let i = n; i < bars.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - n; j < i; j++) {
      if (bars[j].h > hi) hi = bars[j].h;
      if (bars[j].l < lo) lo = bars[j].l;
    }
    hh[i] = hi;
    ll[i] = lo;
  }
  return { hh, ll };
}

export function sma(values, p) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= p) sum -= values[i - p];
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

// Map HTF trend onto LTF bars using only closed HTF candles.
export function htfTrend(ltfBars, htfBars, htfMs) {
  const closes = htfBars.map((b) => b.c);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const byBucket = new Map();
  for (let i = 0; i < htfBars.length; i++) {
    if (e20[i] == null || e50[i] == null) continue;
    const c = htfBars[i].c;
    byBucket.set(htfBars[i].t, c > e20[i] && e20[i] > e50[i] ? 1 : c < e20[i] && e20[i] < e50[i] ? -1 : 0);
  }
  return ltfBars.map((b) => {
    const bucket = Math.floor(b.t / htfMs) * htfMs;
    return byBucket.get(bucket - htfMs) ?? 0;
  });
}

export function buildIndicators(bars, htfBars, htfMs) {
  const closes = bars.map((b) => b.c);
  const { hh, ll } = donchian(bars, 20);
  const qv = bars.map((b) => b.qv);
  const tbq = bars.map((b) => b.tbq);
  const flow1 = bars.map((b, i) => (b.qv > 0 ? b.tbq / b.qv : 0.5));
  const flow3 = new Array(bars.length).fill(0.5);
  for (let i = 0; i < bars.length; i++) {
    const j0 = Math.max(0, i - 2);
    let a = 0;
    let q = 0;
    for (let j = j0; j <= i; j++) { a += tbq[j]; q += qv[j]; }
    flow3[i] = q > 0 ? a / q : 0.5;
  }
  return {
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    atr14: atr(bars, 14),
    hh20: hh,
    ll20: ll,
    vol20: sma(bars.map((b) => b.v), 20),
    flow1,
    flow3,
    htf: htfTrend(bars, htfBars, htfMs),
  };
}

export const PLAYBOOKS = ['TREND_PULLBACK', 'BREAKOUT_RETEST', 'MOMENTUM_BREAK', 'RANGE_REVERSION', 'LIQUIDATION_RECLAIM'];

export function detect(playbook, bars, ind) {
  const { ema20, ema50, atr14, hh20, ll20, vol20, htf } = ind;
  const n = bars.length;
  const sigs = [];
  let pendingLong = null;
  let pendingShort = null;

  const push = (i, side, sl, tag) => {
    if (!Number.isFinite(sl)) return;
    const ref = bars[i].c;
    if (side === 1 && sl >= ref) return;
    if (side === -1 && sl <= ref) return;
    sigs.push({ i, side, sl, tag, t: bars[i].t });
  };

  for (let i = 60; i < n - 1; i++) {
    const b = bars[i];
    const a = atr14[i];
    if (!a || a <= 0 || ema20[i] == null || ema50[i] == null || hh20[i] == null) continue;

    if (playbook === 'TREND_PULLBACK') {
      const h = htf[i];
      if (h === 1) {
        if (!(b.c > ema50[i] && ema20[i] > ema50[i])) continue;
        if (!(b.l <= ema20[i] && b.c >= ema20[i] && b.c > b.o)) continue;
        const lo = Math.min(bars[i - 2].l, bars[i - 1].l, b.l);
        push(i, 1, lo - 0.3 * a, 'pullback');
      } else if (h === -1) {
        if (!(b.c < ema50[i] && ema20[i] < ema50[i])) continue;
        if (!(b.h >= ema20[i] && b.c <= ema20[i] && b.c < b.o)) continue;
        const hi = Math.max(bars[i - 2].h, bars[i - 1].h, b.h);
        push(i, -1, hi + 0.3 * a, 'pullback');
      }
      continue;
    }

    if (playbook === 'BREAKOUT_RETEST') {
      if (b.c > hh20[i] && b.v > 1.3 * vol20[i]) pendingLong = { level: hh20[i], until: i + 8 };
      if (b.c < ll20[i] && b.v > 1.3 * vol20[i]) pendingShort = { level: ll20[i], until: i + 8 };
      if (pendingLong) {
        if (i > pendingLong.until) pendingLong = null;
        else if (b.l <= pendingLong.level + 0.2 * a && b.c >= pendingLong.level && b.c > b.o) {
          push(i, 1, pendingLong.level - 0.5 * a, 'retest');
          pendingLong = null;
        }
      }
      if (pendingShort) {
        if (i > pendingShort.until) pendingShort = null;
        else if (b.h >= pendingShort.level - 0.2 * a && b.c <= pendingShort.level && b.c < b.o) {
          push(i, -1, pendingShort.level + 0.5 * a, 'retest');
          pendingShort = null;
        }
      }
      continue;
    }

    if (playbook === 'MOMENTUM_BREAK') {
      if (b.c > hh20[i] && b.v > 1.5 * vol20[i]) push(i, 1, b.c - 1.0 * a, 'break');
      else if (b.c < ll20[i] && b.v > 1.5 * vol20[i]) push(i, -1, b.c + 1.0 * a, 'break');
      continue;
    }

    if (playbook === 'RANGE_REVERSION') {
      const width = (hh20[i] - ll20[i]) / b.c;
      const slope = Math.abs(ema20[i] - ema20[i - 10]) / b.c;
      if (!(width < 0.05 && slope < 0.01)) continue;
      if (b.l <= ll20[i] + 0.15 * a && b.c > ll20[i] + 0.2 * a && b.c > b.o) {
        push(i, 1, ll20[i] - 0.5 * a, 'range');
      } else if (b.h >= hh20[i] - 0.15 * a && b.c < hh20[i] - 0.2 * a && b.c < b.o) {
        push(i, -1, hh20[i] + 0.5 * a, 'range');
      }
      continue;
    }

    if (playbook === 'LIQUIDATION_RECLAIM') {
      const range = b.h - b.l;
      if (!(range > 0) || b.v <= 2 * vol20[i]) continue;
      const body = Math.abs(b.c - b.o);
      const lowerWick = Math.min(b.o, b.c) - b.l;
      const upperWick = b.h - Math.max(b.o, b.c);
      const move6 = (b.c - bars[i - 6].c) / a;
      if (lowerWick > 1.5 * body && (b.c - b.l) / range > 0.6 && move6 < -1.5) {
        push(i, 1, b.l - 0.3 * a, 'reclaim');
      } else if (upperWick > 1.5 * body && (b.h - b.c) / range > 0.6 && move6 > 1.5) {
        push(i, -1, b.h + 0.3 * a, 'reclaim');
      }
    }
  }
  return sigs;
}

export function flowAllows(flowMode, side, flow1, flow3) {
  if (flowMode === 'off') return true;
  if (flowMode === 'bar') return side === 1 ? flow1 >= 0.55 : flow1 <= 0.45;
  return side === 1 ? flow3 >= 0.55 : flow3 <= 0.45;
}

export function simulate(bars, sig, cfg) {
  const entryIdx = sig.i + 1;
  if (entryIdx >= bars.length) return null;
  const side = sig.side;
  const entry = bars[entryIdx].o * (1 + side * cfg.slip);
  const d = Math.abs(entry - sig.sl);
  if (!(d > 0) || d / entry > 0.2) return null;
  const tp1 = entry + side * cfg.tp1R * d;
  const tp2 = entry + side * cfg.tp2R * d;
  let stop = sig.sl;
  let half = false;
  let gross = 0;
  let exitIdx = -1;
  let reason = 'time';
  let mfe = 0;
  let mae = 0;
  const last = Math.min(bars.length - 1, entryIdx + cfg.maxBars);

  for (let j = entryIdx; j <= last; j++) {
    const b = bars[j];
    const fav = side === 1 ? (b.h - entry) / d : (entry - b.l) / d;
    const adv = side === 1 ? (entry - b.l) / d : (b.h - entry) / d;
    if (fav > mfe) mfe = fav;
    if (adv > mae) mae = adv;

    // Stop is checked first: if a bar contains both SL and TP, assume the worse fill.
    const hitStop = side === 1 ? b.l <= stop : b.h >= stop;
    if (hitStop) {
      gross += (half ? 0.5 : 1) * ((side === 1 ? stop - entry : entry - stop) / d);
      exitIdx = j;
      reason = half ? 'be' : 'sl';
      break;
    }
    if (!half && (side === 1 ? b.h >= tp1 : b.l <= tp1)) {
      gross += 0.5 * ((side === 1 ? tp1 - entry : entry - tp1) / d);
      half = true;
      stop = entry;
    }
    if (half && (side === 1 ? b.h >= tp2 : b.l <= tp2)) {
      gross += 0.5 * ((side === 1 ? tp2 - entry : entry - tp2) / d);
      exitIdx = j;
      reason = 'tp2';
      break;
    }
  }

  if (exitIdx === -1) {
    const b = bars[last];
    gross += (half ? 0.5 : 1) * ((side === 1 ? b.c - entry : entry - b.c) / d);
    exitIdx = last;
    reason = 'time';
  }

  const feeR = 2 * cfg.fee * (entry / d);
  return {
    ...sig,
    entry,
    tp1,
    tp2,
    dist: d,
    distPct: d / entry,
    entryIdx,
    exitIdx,
    reason,
    barsHeld: exitIdx - entryIdx + 1,
    entryT: bars[entryIdx].t,
    exitT: bars[exitIdx].t,
    mfe,
    mae,
    gross,
    feeR,
    r: gross - feeR,
  };
}

function mulberry32(a) {
  return function rnd() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootstrapCI(values, iters = 2000, seed = 42) {
  if (values.length < 5) return [NaN, NaN];
  const rnd = mulberry32(seed);
  const means = new Array(iters);
  for (let k = 0; k < iters; k++) {
    let s = 0;
    for (let i = 0; i < values.length; i++) s += values[(rnd() * values.length) | 0];
    means[k] = s / values.length;
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * iters)], means[Math.floor(0.975 * iters)]];
}

export function stats(trades) {
  const n = trades.length;
  if (!n) return { n: 0, winRate: NaN, avgR: NaN, sd: NaN, pf: NaN, maxDD: NaN, tp2Rate: NaN, slRate: NaN, beRate: NaN, timeRate: NaN, tstat: NaN, ciLo: NaN, ciHi: NaN };
  const rs = trades.map((t) => t.r);
  const sum = rs.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  let gp = 0;
  let gl = 0;
  let wins = 0;
  for (const r of rs) {
    if (r > 0) { wins++; gp += r; }
    else if (r < 0) gl -= r;
  }
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const t of [...trades].sort((a, b) => a.entryT - b.entryT)) {
    eq += t.r;
    if (eq > peak) peak = eq;
    if (peak - eq > dd) dd = peak - eq;
  }
  const count = (reason) => trades.filter((t) => t.reason === reason).length / n;
  const [ciLo, ciHi] = bootstrapCI(rs);
  return {
    n,
    winRate: wins / n,
    avgR: mean,
    sd,
    pf: gl > 0 ? gp / gl : gp > 0 ? Infinity : 0,
    maxDD: dd,
    tp2Rate: count('tp2'),
    slRate: count('sl'),
    beRate: count('be'),
    timeRate: count('time'),
    tstat: sd > 0 ? mean / (sd / Math.sqrt(n)) : 0,
    ciLo,
    ciHi,
  };
}
