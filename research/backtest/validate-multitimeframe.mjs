// Stage B: validate the surviving cell family with production-like multi-timeframe data.
// Uses committed 15m cache for 30 symbols; derives 1h EMA/ATR and 4h trend exactly
// like P2 fact pack + P3 gates (15m flow3, 1h structure, 4h trend).
// Usage: node research/backtest/validate-multitimeframe.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregate, buildIndicators, detect, simulate, stats, bootstrapCI,
  flowAllows, ema, atr
} from './lib/engine.mjs';

const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
const meta = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'meta.json'), 'utf8'));
const symbols = Object.entries(meta.symbols).filter(([, v]) => !v.skipped)
  .map(([symbol, v]) => ({ symbol, universe: v.universe === 'tradfi' ? 'tradfi' : 'crypto' }));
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
  const file = path.join(DATA_DIR, `${symbol}.json`);
  if (!fs.existsSync(file)) return null;
  const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(cached.bars) && cached.bars.length > 1000 ? cached.bars : null;
};

const allBars = [];
for (const s of symbols) {
  const bars = readBars(s.symbol);
  if (bars) allBars.push({ ...s, bars });
}
const times = allBars.flatMap((s) => s.bars.map((b) => b.t)).sort((a, b) => a - b);
const t0 = times[0], t1 = times[times.length - 1];
const windowOf = (t) => Math.min(WINDOWS - 1, Math.max(0, Math.floor(((t - t0) / (t1 - t0)) * WINDOWS)));

const output = { generatedAt: new Date().toISOString(), symbols: allBars.length, byConfig: {} };
for (const hours of [8, 12, 24, 48]) {
  const bucket = hours <= 8 ? '4-8h' : hours <= 24 ? '8-24h' : '24-48h';
  const reachKey = bucket === '4-8h' ? '8h' : bucket === '8-24h' ? '24h' : '48h';
  const rr = rules.rr[bucket];
  const trades = [];
  for (const s of allBars) {
    const bars = s.bars;
    const h1 = aggregate(bars, 3_600_000);
    const h4 = aggregate(bars, 14_400_000);
    const ind = buildIndicators(bars, h4, 14_400_000); // flow3 from 15m bars, htf from 4h
    const closes1 = h1.map((b) => b.c);
    const e20 = ema(closes1, 20), e50 = ema(closes1, 50), a1 = atr(h1, 14);
    const idx1 = new Map(h1.map((b, i) => [b.t, i]));

    for (const sig of detect('BREAKOUT_RETEST', bars, ind)) {
      if (!flowAllows('avg3', sig.side, ind.flow1[sig.i], ind.flow3[sig.i])) continue;
      const i1 = idx1.get(Math.floor(sig.t / 3_600_000) * 3_600_000);
      const trend1 = i1 !== undefined && e20[i1] !== null && e50[i1] !== null
        ? (sig.side === 1 ? closes1[i1] > e20[i1] && e20[i1] > e50[i1] : closes1[i1] < e20[i1] && e20[i1] < e50[i1]) : false;
      const trend4 = ind.htf[sig.i] === sig.side;
      const atrPct = i1 !== undefined && a1[i1] ? (a1[i1] / closes1[i1]) * 100 : NaN;
      const hour = new Date(sig.t).getUTCHours();
      const weekday = [1, 2, 3, 4, 5].includes(new Date(sig.t).getUTCDay());
      const sessionOk = s.universe === 'tradfi' ? (weekday && hour >= 14.5 && hour < 21) : (hour >= 7 && hour < 16);
      const volOk = atrPct >= rules.vol.minPct && atrPct <= rules.vol.maxPct;
      if (!(trend1 && trend4 && sessionOk && volOk)) continue;

      const trade = simulate(bars, sig, { fee: FEE, slip: SLIP[s.universe], tp1R: 1, tp2R: 2, maxBars: hours * 4 });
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
fs.writeFileSync(path.join(OUT_DIR, 'validate-multitimeframe.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
