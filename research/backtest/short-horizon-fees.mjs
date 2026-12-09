// Research: can 1h/2h tickets exist with maker-maker + BNB fee discount?
// Uses the committed 15m cache in research/backtest/data (no network).
// Usage: node research/backtest/short-horizon-fees.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregate, buildIndicators, detect, simulate, stats, bootstrapCI,
  flowAllows, ema, atr
} from './lib/engine.mjs';

const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
fs.mkdirSync(OUT_DIR, { recursive: true });

const meta = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'meta.json'), 'utf8'));
const symbols = Object.entries(meta.symbols)
  .filter(([, info]) => !info.skipped)
  .map(([symbol, info]) => ({ symbol, universe: info.universe }));
const days = meta.days || 240;

const FEES = {
  'current taker-taker': 0.0005,
  'maker-maker': 0.0002,
  'maker-maker BNB-10%': 0.00018
};
const SLIP = { crypto: 0.0002, tradfi: 0.0006 };
const COST_LIMIT = { crypto: 0.10, tradfi: 0.12 };
const TP1_MAX = { crypto: 0.81, tradfi: 0.60 };
const HORIZONS = { '1h': 1, '2h': 2 };
const PLAYBOOKS = ['TREND_PULLBACK', 'BREAKOUT_RETEST', 'MOMENTUM_BREAK'];
const BNB = 'maker-maker BNB-10%';

const readBars = (symbol) => {
  const file = path.join(DATA_DIR, `${symbol}.json`);
  if (!fs.existsSync(file)) return null;
  const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(cached.bars) ? cached.bars : null;
};
const pct = (a, b) => Math.abs(b / a - 1) * 100;
const quantile = (xs, q) => {
  if (!xs.length) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
};
const round = (x, n = 4) => Number.isFinite(x) ? +x.toFixed(n) : null;
const costMin = (fee, slip, universe) => (2 * (fee + slip) / COST_LIMIT[universe]) * 100;
const summarize = (trades) => {
  const s = stats(trades);
  const ci = bootstrapCI(trades.map((t) => t.r), 1000);
  return {
    n: s.n, avgR: round(s.avgR), ci95: [round(ci[0]), round(ci[1])],
    winRate: round(s.winRate, 3), pf: round(s.pf, 3),
    tp1HitRate: round(trades.length ? trades.filter((t) => t.reason === 'tp2' || t.reason === 'be').length / trades.length : NaN, 3),
    slRate: round(s.slRate, 3),
    timeRate: round(s.timeRate, 3),
    perSymbolPerDay: round(s.n / (days * symbols.length), 3),
    perDayAcrossUniverse: round(s.n / days, 2)
  };
};

// ---------- 1. Empirical movement distribution ----------
const moves = { crypto: { '1h': [], '2h': [] }, tradfi: { '1h': [], '2h': [] } };
for (const { symbol, universe } of symbols) {
  const bars = readBars(symbol);
  if (!bars) continue;
  for (const [label, hours] of Object.entries(HORIZONS)) {
    const hb = hours === 1 ? aggregate(bars, 3_600_000) : aggregate(bars, 7_200_000);
    for (let i = 1; i < hb.length; i++) moves[universe][label].push(pct(hb[i - 1].c, hb[i].c));
  }
}
const movement = {};
for (const universe of ['crypto', 'tradfi']) {
  movement[universe] = {};
  for (const h of ['1h', '2h']) {
    const xs = moves[universe][h];
    movement[universe][h] = {
      n: xs.length,
      p50: round(quantile(xs, 0.5), 3),
      p75: round(quantile(xs, 0.75), 3),
      p90: round(quantile(xs, 0.90), 3),
      tp1MaxAt07: round(0.7 * quantile(xs, 0.75), 3)
    };
  }
}

// ---------- 2. Cost/reach feasibility window ----------
const feasibility = {};
for (const universe of ['crypto', 'tradfi']) {
  feasibility[universe] = {};
  for (const [name, fee] of Object.entries(FEES)) {
    const noSlip = costMin(fee, 0, universe);
    const withSlip = costMin(fee, SLIP[universe], universe);
    const reach = TP1_MAX[universe];
    feasibility[universe][name] = {
      minStopNoSlip: round(noSlip, 3),
      minStopWithSlip: round(withSlip, 3),
      reachMax: reach,
      feasibleNoSlip: noSlip <= reach,
      feasibleWithSlip: withSlip <= reach,
      windowNoSlip: round(reach - noSlip, 3),
      windowWithSlip: round(reach - withSlip, 3)
    };
  }
}

// ---------- 3. Real trade simulation with 1h/2h time stops ----------
const allTrades = [];
for (const horizon of ['1h', '2h']) {
  const maxBars = HORIZONS[horizon] * 4;
  for (const [feeName, fee] of Object.entries(FEES)) {
    for (const { symbol, universe } of symbols) {
      const bars = readBars(symbol);
      if (!bars || bars.length < 400) continue;
      const splitT = bars[Math.floor(bars.length * 0.7)].t;
      const h1 = aggregate(bars, 3_600_000);
      const h4 = aggregate(bars, 14_400_000);
      const ind = buildIndicators(bars, h4, 14_400_000);
      const closes1 = h1.map((b) => b.c);
      const e20 = ema(closes1, 20), e50 = ema(closes1, 50), a1 = atr(h1, 14);
      const idx1 = new Map(h1.map((b, i) => [b.t, i]));

      for (const playbook of PLAYBOOKS) {
        for (const sig of detect(playbook, bars, ind)) {
          if (!flowAllows('avg3', sig.side, ind.flow1[sig.i], ind.flow3[sig.i])) continue;
          const trade = simulate(bars, sig, { fee, slip: SLIP[universe], tp1R: 1, tp2R: 2, maxBars });
          if (!trade) continue;
          const stopPct = trade.distPct * 100;
          if (stopPct < costMin(fee, 0, universe) || stopPct > TP1_MAX[universe]) continue;
          const i1 = idx1.get(Math.floor(sig.t / 3_600_000) * 3_600_000);
          const trend1 = i1 !== undefined && e20[i1] !== null && e50[i1] !== null
            ? (sig.side === 1 ? closes1[i1] > e20[i1] && e20[i1] > e50[i1] : closes1[i1] < e20[i1] && e20[i1] < e50[i1])
            : false;
          const hour = new Date(sig.t).getUTCHours();
          const atrPct = i1 !== undefined && a1[i1] ? (a1[i1] / closes1[i1]) * 100 : NaN;
          allTrades.push({
            ...trade, horizon, feeName, symbol, universe, playbook,
            oos: sig.t > splitT,
            stopPct: round(stopPct, 3),
            stopBucket: stopPct < 0.5 ? '<0.5' : stopPct < 0.7 ? '0.5-0.7' : '>=0.7',
            trend1,
            trend4: ind.htf[sig.i] === sig.side,
            sessionOk: universe === 'tradfi' ? true : hour >= 7 && hour < 16,
            volOk: atrPct >= 0.4 && atrPct <= 2.5,
            costSlipOk: stopPct >= costMin(fee, SLIP[universe], universe)
          });
        }
      }
    }
  }
}

const results = {};
for (const horizon of ['1h', '2h']) {
  for (const feeName of Object.keys(FEES)) {
    const base = allTrades.filter((t) => t.horizon === horizon && t.feeName === feeName);
    const key = `${horizon}|${feeName}`;
    results[key] = {
      all: summarize(base),
      oos: summarize(base.filter((t) => t.oos)),
      strict: summarize(base.filter((t) => t.trend1 && t.trend4 && t.sessionOk && t.volOk && t.costSlipOk)),
      strictOos: summarize(base.filter((t) => t.oos && t.trend1 && t.trend4 && t.sessionOk && t.volOk && t.costSlipOk)),
      byPlaybook: Object.fromEntries(PLAYBOOKS.map((p) => [p, summarize(base.filter((t) => t.playbook === p))])),
      byUniverse: Object.fromEntries(['crypto', 'tradfi'].map((u) => [u, summarize(base.filter((t) => t.universe === u))])),
      byStop: Object.fromEntries(['<0.5', '0.5-0.7', '>=0.7'].map((b) => [b, summarize(base.filter((t) => t.stopBucket === b))]))
    };
  }
}

// Best subsets with enough samples under the BNB scenario.
const candidates = [];
for (const horizon of ['1h', '2h']) {
  const base = allTrades.filter((t) => t.horizon === horizon && t.feeName === BNB);
  const dims = {
    playbook: PLAYBOOKS, universe: ['crypto', 'tradfi'], stop: ['<0.5', '0.5-0.7', '>=0.7']
  };
  for (const [dim, values] of Object.entries(dims)) {
    for (const v of values) {
      const subset = base.filter((t) => (dim === 'playbook' ? t.playbook : dim === 'universe' ? t.universe : t.stopBucket) === v);
      const s = summarize(subset);
      if (s.n >= 100) candidates.push({ horizon, dim, value: v, ...s });
    }
  }
  const strictOos = base.filter((t) => t.oos && t.trend1 && t.trend4 && t.sessionOk && t.volOk && t.costSlipOk);
  if (strictOos.length >= 100) candidates.push({ horizon, dim: 'strict', value: 'trend+session+vol+costSlip', ...summarize(strictOos) });
}
candidates.sort((a, b) => (b.avgR ?? -9) - (a.avgR ?? -9));

const output = {
  generatedAt: new Date().toISOString(), days, symbols: symbols.length,
  assumptions: {
    fees: FEES, slip: SLIP, costLimit: COST_LIMIT, tp1Max: TP1_MAX,
    note: '1h maps to the 2h bucket; reach uses 2h TP1 max. Cost gate excludes slip (as src/rules/gates.ts does); strict subset additionally requires the with-slip cost floor.'
  },
  movement, feasibility, results, topCandidates: candidates.slice(0, 12)
};
fs.writeFileSync(path.join(OUT_DIR, 'short-horizon.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify({
  movement, feasibility,
  headline: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, {
    all: v.all, oos: v.oos, strict: v.strict, strictOos: v.strictOos
  }])),
  topCandidates: candidates.slice(0, 12)
}, null, 2));
