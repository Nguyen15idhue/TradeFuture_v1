// Semi-automatic search: code gates + human choice, walk-forward, multiple-testing aware.
// Stage A: 1h screen over the real >=30M universe (cached by fetch-1h-universe.mjs).
// Usage: node research/backtest/human-loop-search.mjs [maxSymbols]
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregate, buildIndicators, detect, simulate, stats, bootstrapCI,
  flowAllows, ema, atr
} from './lib/engine.mjs';

const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
const MAX_SYMBOLS = Number(process.argv[2] || 250);
const universeSample = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'universe-sample.json'), 'utf8'));
const rules = JSON.parse(fs.readFileSync(path.resolve('src/rules/rules.v2.json'), 'utf8'));
const symbols = universeSample.symbols.slice(0, MAX_SYMBOLS).map((s) => ({ ...s, universe: s.contractType === 'TRADIFI_PERPETUAL' ? 'tradfi' : 'crypto' }));

const FEES = {
  'vip0-maker-bnb': 0.00018,
  'vip0-maker': 0.0002,
  'vip0-mixed-bnb': 0.000315, // maker in, taker out (SL), BNB discounted
  'current-taker': 0.0005
};
const SLIP = { crypto: 0.0002, tradfi: 0.0006 };
const COST_LIMIT = rules.costGate;
const HORIZONS = [1, 2, 4, 8, 12, 24, 48];
const PLAYBOOKS = ['TREND_PULLBACK', 'BREAKOUT_RETEST', 'MOMENTUM_BREAK', 'RANGE_REVERSION', 'LIQUIDATION_RECLAIM'];
const HUMAN = ['code-only', 'human-filters', 'human-top4'];

const bucketFor = (h) => h <= 2 ? '2h' : h <= 4 ? '1-4h' : h <= 8 ? '4-8h' : h <= 24 ? '8-24h' : '24-48h';
const REACH_KEY = { '2h': '2h', '1-4h': '4h', '4-8h': '8h', '8-24h': '24h', '24-48h': '48h' };
const round = (x, n = 4) => Number.isFinite(x) ? +x.toFixed(n) : null;

const readBars = (symbol) => {
  const file = path.join(DATA_DIR, `${symbol}_1h.json`);
  if (!fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(j.bars) && j.bars.length > 1000 ? j.bars : null;
};

// Compact per-signal data, fee-independent (feeR is added later).
const compact = new Map(); // key `${playbook}|${hours}` -> trades[]
for (const s of symbols) {
  const bars = readBars(s.symbol);
  if (!bars) continue;
  const t0 = bars[0].t, t1 = bars[bars.length - 1].t;
  const trainEnd = t0 + (t1 - t0) * 0.6;
  const valEnd = t0 + (t1 - t0) * 0.8;
  const h4 = aggregate(bars, 14_400_000);
  const ind = buildIndicators(bars, h4, 14_400_000);
  const closes = bars.map((b) => b.c);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), a14 = atr(bars, 14);

  for (const playbook of PLAYBOOKS) {
    for (const sig of detect(playbook, bars, ind)) {
      if (!flowAllows('avg3', sig.side, ind.flow1[sig.i], ind.flow3[sig.i])) continue;
      const i = sig.i;
      const trend1 = e20[i] !== null && e50[i] !== null
        ? (sig.side === 1 ? closes[i] > e20[i] && e20[i] > e50[i] : closes[i] < e20[i] && e20[i] < e50[i])
        : false;
      const trend4 = ind.htf[i] === sig.side;
      const atrPct = a14[i] && closes[i] ? (a14[i] / closes[i]) * 100 : NaN;
      const hour = new Date(sig.t).getUTCHours();
      const weekday = [1, 2, 3, 4, 5].includes(new Date(sig.t).getUTCDay());
      const sessionOk = s.universe === 'tradfi' ? (weekday && hour >= 14.5 && hour < 21) : (hour >= 7 && hour < 16);
      const volOk = atrPct >= rules.vol.minPct && atrPct <= rules.vol.maxPct;
      const flowMargin = Math.abs(ind.flow3[i] - 0.5);
      const score = (trend1 ? 1 : 0) + (trend4 ? 1 : 0) + (volOk ? 0.5 : 0) + flowMargin * 2;

      for (const hours of HORIZONS) {
        const trade = simulate(bars, sig, { fee: 0, slip: SLIP[s.universe], tp1R: 1, tp2R: 2, maxBars: hours });
        if (!trade) continue;
        const stopPct = trade.distPct * 100;
        const rr = rules.rr[bucketFor(hours)];
        if (stopPct < rr[0] || stopPct > rr[1]) continue;
        const reach = rules.reach[s.universe][REACH_KEY[bucketFor(hours)]].tp1Max;
        if (stopPct > reach) continue;
        const key = `${playbook}|${hours}`;
        if (!compact.has(key)) compact.set(key, []);
        compact.get(key).push({
          gross: trade.gross,
          feePerR: 2 / (stopPct / 100), // multiplied by per-side fee later
          stopPct,
          universe: s.universe,
          symbol: s.symbol,
          phase: sig.t < trainEnd ? 'train' : sig.t < valEnd ? 'val' : 'test',
          date: new Date(sig.t).toISOString().slice(0, 10),
          score, trend1, trend4, sessionOk, volOk
        });
      }
    }
  }
}

const summarize = (trades) => {
  const s = stats(trades);
  const ci = bootstrapCI(trades.map((t) => t.r), 1000);
  return {
    n: s.n, avgR: round(s.avgR), ci95: [round(ci[0]), round(ci[1])],
    pf: round(s.pf, 3), winRate: round(s.winRate, 3), tstat: round(s.tstat, 2)
  };
};

const cells = [];
for (const [key, base] of compact) {
  const [playbook, hoursStr] = key.split('|');
  const hours = Number(hoursStr);
  for (const [feeName, fee] of Object.entries(FEES)) {
    const minStop = (2 * fee / COST_LIMIT.crypto) * 100; // replaced per universe below
    const scored = base.filter((t) => t.stopPct >= (2 * fee / COST_LIMIT[t.universe]) * 100);
    for (const human of HUMAN) {
      let pool = scored;
      if (human !== 'code-only') {
        pool = pool.filter((t) => t.trend1 && t.trend4 && t.sessionOk && t.volOk);
      }
      if (human === 'human-top4') {
        const byDate = new Map();
        for (const t of pool) {
          if (!byDate.has(t.date)) byDate.set(t.date, []);
          byDate.get(t.date).push(t);
        }
        pool = [...byDate.values()].flatMap((list) => list.sort((a, b) => b.score - a.score).slice(0, 4));
      }
      const withR = pool.map((t) => ({ ...t, r: t.gross - fee * t.feePerR }));
      const train = withR.filter((t) => t.phase === 'train');
      const val = withR.filter((t) => t.phase === 'val');
      const test = withR.filter((t) => t.phase === 'test');
      if (train.length + val.length + test.length < 50) continue;
      cells.push({
        playbook, hours, feeName, human,
        pretest: summarize([...train, ...val]),
        train: summarize(train), val: summarize(val), test: summarize(test),
        symbolsWithTest: new Set(test.map((t) => t.symbol)).size,
        testSymbolPositive: new Set(test.filter((t) => t.r > 0).map((t) => t.symbol)).size,
        all: summarize(withR)
      });
    }
  }
}

// Selection: train positive & big enough → validate → test. Multiple-testing guard: t-stat > 3.5.
const trained = cells.filter((c) => c.train.n >= 200 && c.train.avgR > 0 && c.train.pf > 1);
const validated = trained.filter((c) => c.val.n >= 50 && c.val.avgR > 0 && c.val.pf > 1);
const survived = validated.filter((c) => c.test.n >= 50 && c.test.avgR > 0 && c.test.ci95[0] > 0 && c.test.tstat > 3.5);
// Honest semi-automatic model: at the start of the test window the human only
// knows train+val. Select on that, then evaluate on the untouched test window.
const pretestPicked = cells.filter((c) => c.pretest.n >= 300 && c.pretest.avgR > 0 && c.pretest.pf > 1);
const pretestSurvived = pretestPicked.filter((c) => c.test.n >= 50 && c.test.avgR > 0 && c.test.ci95[0] > 0 && c.test.tstat > 3.5);
const allPositiveTest = cells.filter((c) => c.test.n >= 50 && c.test.avgR > 0);
const ranked = [...pretestPicked].sort((a, b) => (b.pretest.avgR ?? -9) - (a.pretest.avgR ?? -9)).slice(0, 15);

const output = {
  generatedAt: new Date().toISOString(),
  symbols: symbols.length,
  availableDataFiles: symbols.filter((s) => readBars(s.symbol)).length,
  assumptions: {
    fees: FEES, slip: SLIP, costLimit: COST_LIMIT,
    note: 'Stage A uses 1h bars only; 15m flow/1h structure of the real fact pack is approximated. Human filters = trend1+4, session, vol; top4 keeps 4 best signals/day universe-wide.'
  },
  counts: {
    totalCells: cells.length, trainPositive: trained.length, trainValPositive: validated.length,
    survivedStrict: survived.length, pretestPicked: pretestPicked.length,
    pretestSurvived: pretestSurvived.length, positiveTestAny: allPositiveTest.length
  },
  survived, pretestSurvived, rankedByPretest: ranked, validatedTop: validated.slice(0, 20)
};
fs.writeFileSync(path.join(OUT_DIR, 'human-loop-search.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify({
  counts: output.counts,
  availableDataFiles: output.availableDataFiles,
  survived: survived.slice(0, 10),
  pretestSurvived: pretestSurvived.slice(0, 10),
  rankedByPretest: ranked.slice(0, 10)
}, null, 2));
