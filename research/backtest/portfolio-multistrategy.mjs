// Portfolio test: run all playbooks/horizons together under semi-automatic rules.
// Usage: node research/backtest/portfolio-multistrategy.mjs 1h|15m
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregate, buildIndicators, detect, simulate, stats, bootstrapCI,
  flowAllows, ema, atr
} from './lib/engine.mjs';

const MODE = process.argv[2] || '1h';
const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
const rules = JSON.parse(fs.readFileSync(path.resolve('src/rules/rules.v2.json'), 'utf8'));
const FEE = 0.00018;
const SLIP = { crypto: 0.0002, tradfi: 0.0006 };
const RISK_PER_TRADE = 0.5; // percent of equity; 4 concurrent = 2% <= 3% cap
const MAX_POSITIONS = 4;
const MAX_PORTFOLIO_RISK = 3;
const TOP_PER_DAY = 4;
const PLAYBOOKS = ['TREND_PULLBACK', 'BREAKOUT_RETEST', 'MOMENTUM_BREAK', 'RANGE_REVERSION', 'LIQUIDATION_RECLAIM'];
const HOURS = [1, 2, 4, 8, 12, 24, 48];
const WINDOWS = 5;
const round = (x, n = 4) => Number.isFinite(x) ? +x.toFixed(n) : null;

const bucketFor = (h) => h <= 2 ? '2h' : h <= 4 ? '1-4h' : h <= 8 ? '4-8h' : h <= 24 ? '8-24h' : '24-48h';
const reachKey = { '2h': '2h', '1-4h': '4h', '4-8h': '8h', '8-24h': '24h', '24-48h': '48h' };

const readBars = (symbol, ext) => {
  const file = path.join(DATA_DIR, `${symbol}${ext}`);
  if (!fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(j.bars) && j.bars.length > 1000 ? j.bars : null;
};

let symbols, ext, barsPerHour;
if (MODE === '1h') {
  const sample = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'universe-sample.json'), 'utf8')).symbols;
  symbols = sample.map((s) => ({ symbol: s.symbol, universe: s.contractType === 'TRADIFI_PERPETUAL' ? 'tradfi' : 'crypto' }));
  ext = '_1h.json'; barsPerHour = 1;
} else {
  const meta = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'meta.json'), 'utf8'));
  symbols = Object.entries(meta.symbols).filter(([, v]) => !v.skipped)
    .map(([symbol, v]) => ({ symbol, universe: v.universe === 'tradfi' ? 'tradfi' : 'crypto' }));
  ext = '.json'; barsPerHour = 4;
}

const loaded = symbols.map((s) => ({ ...s, bars: readBars(s.symbol, ext) })).filter((s) => s.bars);
const times = loaded.flatMap((s) => s.bars.map((b) => b.t)).sort((a, b) => a - b);
const t0 = times[0], t1 = times[times.length - 1];
const windowOf = (t) => Math.min(WINDOWS - 1, Math.max(0, Math.floor(((t - t0) / (t1 - t0)) * WINDOWS)));

const all = [];
for (const s of loaded) {
  const bars = s.bars;
  const h1 = barsPerHour === 1 ? bars : aggregate(bars, 3_600_000);
  const h4 = aggregate(h1, 14_400_000);
  const ind = buildIndicators(bars, h4, 14_400_000);
  const closes = h1.map((b) => b.c);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), a14 = atr(h1, 14);
  const idx1 = new Map(h1.map((b, i) => [b.t, i]));

  for (const playbook of PLAYBOOKS) {
    for (const sig of detect(playbook, bars, ind)) {
      if (!flowAllows('avg3', sig.side, ind.flow1[sig.i], ind.flow3[sig.i])) continue;
      const i1 = idx1.get(Math.floor(sig.t / 3_600_000) * 3_600_000);
      const trend1 = i1 !== undefined && e20[i1] !== null && e50[i1] !== null
        ? (sig.side === 1 ? closes[i1] > e20[i1] && e20[i1] > e50[i1] : closes[i1] < e20[i1] && e20[i1] < e50[i1]) : false;
      const trend4 = ind.htf[sig.i] === sig.side;
      const atrPct = i1 !== undefined && a14[i1] ? (a14[i1] / closes[i1]) * 100 : NaN;
      const hour = new Date(sig.t).getUTCHours();
      const weekday = [1, 2, 3, 4, 5].includes(new Date(sig.t).getUTCDay());
      const sessionOk = s.universe === 'tradfi' ? (weekday && hour >= 14.5 && hour < 21) : (hour >= 7 && hour < 16);
      const volOk = atrPct >= rules.vol.minPct && atrPct <= rules.vol.maxPct;
      if (!(trend1 && trend4 && sessionOk && volOk)) continue;

      for (const hours of HOURS) {
        const bucket = bucketFor(hours);
        const rr = rules.rr[bucket];
        const trade = simulate(bars, sig, { fee: FEE, slip: SLIP[s.universe], tp1R: 1, tp2R: 2, maxBars: hours * barsPerHour });
        if (!trade) continue;
        const stopPct = trade.distPct * 100;
        if (stopPct < (2 * FEE / rules.costGate[s.universe]) * 100) continue;
        if (stopPct > rules.reach[s.universe][reachKey[bucket]].tp1Max) continue;
        if (stopPct < rr[0] || stopPct > rr[1]) continue;
        all.push({
          symbol: s.symbol, universe: s.universe, playbook, hours,
          entryT: trade.entryT, exitT: trade.exitT, r: trade.r,
          score: (trend1 ? 1 : 0) + (trend4 ? 1 : 0) + (volOk ? 0.5 : 0) + Math.abs(ind.flow3[sig.i] - 0.5) * 2,
          date: new Date(trade.entryT).toISOString().slice(0, 10),
          window: windowOf(trade.entryT)
        });
      }
    }
  }
}

// Human picks the 4 best ideas per day across all strategies/symbols.
const byDate = new Map();
for (const t of all) {
  if (!byDate.has(t.date)) byDate.set(t.date, []);
  byDate.get(t.date).push(t);
}
const dailyPicks = [...byDate.values()].flatMap((list) => list.sort((a, b) => b.score - a.score).slice(0, TOP_PER_DAY));
dailyPicks.sort((a, b) => a.entryT - b.entryT);

// Enforce concurrent-position and portfolio-risk caps.
const accepted = [];
for (const t of dailyPicks) {
  const overlapping = accepted.filter((a) => a.entryT <= t.entryT && t.entryT < a.exitT).length;
  if (overlapping >= MAX_POSITIONS) continue;
  if ((overlapping + 1) * RISK_PER_TRADE > MAX_PORTFOLIO_RISK) continue;
  accepted.push(t);
}

const summarize = (trades) => {
  const s = stats(trades);
  const ci = bootstrapCI(trades.map((t) => t.r), 1000);
  const sorted = [...trades].sort((a, b) => a.exitT - b.exitT);
  let eq = 0, peak = 0, dd = 0;
  for (const t of sorted) {
    eq += t.r * RISK_PER_TRADE; // portfolio return in % of equity
    if (eq > peak) peak = eq;
    if (peak - eq > dd) dd = peak - eq;
  }
  return {
    n: s.n, avgR: round(s.avgR), ci95: [round(ci[0]), round(ci[1])],
    pf: round(s.pf, 3), winRate: round(s.winRate, 3),
    returnPct: round(eq, 2), maxDdPct: round(dd, 2),
    symbols: new Set(trades.map((t) => t.symbol)).size,
    playbooks: [...new Set(trades.map((t) => t.playbook))]
  };
};

const output = {
  generatedAt: new Date().toISOString(), mode: MODE, symbols: loaded.length,
  assumptions: { fee: FEE, slip: SLIP, riskPerTrade: RISK_PER_TRADE, maxPositions: MAX_POSITIONS, topPerDay: TOP_PER_DAY },
  signalsAll: all.length, dailyPicks: dailyPicks.length, accepted: accepted.length,
  portfolio: summarize(accepted),
  byWindow: Array.from({ length: WINDOWS }, (_, w) => summarize(accepted.filter((t) => t.window === w))),
  byPlaybook: Object.fromEntries(PLAYBOOKS.map((p) => [p, summarize(accepted.filter((t) => t.playbook === p))])),
  noCaps: summarize(dailyPicks)
};
fs.writeFileSync(path.join(OUT_DIR, `portfolio-${MODE}.json`), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
