// Regime check for the surviving cell family: is BREAKOUT_RETEST + human filters
// positive across time windows, or only in the last one?
// Usage: node research/backtest/regime-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregate, buildIndicators, detect, simulate, stats, bootstrapCI,
  flowAllows, ema, atr
} from './lib/engine.mjs';

const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
const sample = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'universe-sample.json'), 'utf8')).symbols;
const rules = JSON.parse(fs.readFileSync(path.resolve('src/rules/rules.v2.json'), 'utf8'));
const FEE = 0.00018;
const SLIP = { crypto: 0.0002, tradfi: 0.0006 };
const WINDOWS = 5;
const round = (x, n = 4) => Number.isFinite(x) ? +x.toFixed(n) : null;
const summarize = (trades) => {
  const s = stats(trades);
  const ci = bootstrapCI(trades.map((t) => t.r), 1000);
  return {
    n: s.n, avgR: round(s.avgR), ci95: [round(ci[0]), round(ci[1])],
    pf: round(s.pf, 3), winRate: round(s.winRate, 3), tstat: round(s.tstat, 2)
  };
};

const readBars = (symbol) => {
  const file = path.join(DATA_DIR, `${symbol}_1h.json`);
  if (!fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(j.bars) && j.bars.length > 1000 ? j.bars : null;
};

const allBars = [];
for (const s of sample) {
  const bars = readBars(s.symbol);
  if (bars) allBars.push({ ...s, universe: s.contractType === 'TRADIFI_PERPETUAL' ? 'tradfi' : 'crypto', bars });
}
const times = allBars.flatMap((s) => s.bars.map((b) => b.t)).sort((a, b) => a - b);
const t0 = times[0], t1 = times[times.length - 1];
const edges = Array.from({ length: WINDOWS + 1 }, (_, i) => t0 + ((t1 - t0) * i) / WINDOWS);
const windowOf = (t) => Math.min(WINDOWS - 1, Math.max(0, Math.floor(((t - t0) / (t1 - t0)) * WINDOWS)));

const output = { generatedAt: new Date().toISOString(), symbols: allBars.length, windows: [], byConfig: {} };
for (const hours of [8, 12, 24, 48]) {
  const bucket = hours <= 8 ? '4-8h' : hours <= 24 ? '8-24h' : '24-48h';
  const reachKey = bucket === '4-8h' ? '8h' : bucket === '8-24h' ? '24h' : '48h';
  const rr = rules.rr[bucket];
  const trades = [];
  for (const s of allBars) {
    const bars = s.bars;
    const h4 = aggregate(bars, 14_400_000);
    const ind = buildIndicators(bars, h4, 14_400_000);
    const closes = bars.map((b) => b.c);
    const e20 = ema(closes, 20), e50 = ema(closes, 50), a14 = atr(bars, 14);
    for (const sig of detect('BREAKOUT_RETEST', bars, ind)) {
      if (!flowAllows('avg3', sig.side, ind.flow1[sig.i], ind.flow3[sig.i])) continue;
      const i = sig.i;
      const trend1 = e20[i] !== null && e50[i] !== null
        ? (sig.side === 1 ? closes[i] > e20[i] && e20[i] > e50[i] : closes[i] < e20[i] && e20[i] < e50[i]) : false;
      const trend4 = ind.htf[i] === sig.side;
      const atrPct = a14[i] ? (a14[i] / closes[i]) * 100 : NaN;
      const hour = new Date(sig.t).getUTCHours();
      const weekday = [1, 2, 3, 4, 5].includes(new Date(sig.t).getUTCDay());
      const sessionOk = s.universe === 'tradfi' ? (weekday && hour >= 14.5 && hour < 21) : (hour >= 7 && hour < 16);
      const volOk = atrPct >= rules.vol.minPct && atrPct <= rules.vol.maxPct;
      if (!(trend1 && trend4 && sessionOk && volOk)) continue;
      const trade = simulate(bars, sig, { fee: FEE, slip: SLIP[s.universe], tp1R: 1, tp2R: 2, maxBars: hours });
      if (!trade) continue;
      const stopPct = trade.distPct * 100;
      if (stopPct < (2 * FEE / rules.costGate[s.universe]) * 100) continue;
      if (stopPct > rules.reach[s.universe][reachKey].tp1Max) continue;
      if (stopPct < rr[0] || stopPct > rr[1]) continue;
      trades.push({ ...trade, window: windowOf(sig.t), symbol: s.symbol, universe: s.universe });
    }
  }
  output.byConfig[`${hours}h`] = {
    overall: summarize(trades),
    windows: Array.from({ length: WINDOWS }, (_, w) => summarize(trades.filter((t) => t.window === w))),
    early: summarize(trades.filter((t) => t.window < 3)),
    late: summarize(trades.filter((t) => t.window >= 3))
  };
}
output.windows = edges.map((t, i) => ({ i, from: new Date(t).toISOString(), to: new Date(edges[i + 1] ?? t1).toISOString() })).slice(0, WINDOWS);
fs.writeFileSync(path.join(OUT_DIR, 'regime-check.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
