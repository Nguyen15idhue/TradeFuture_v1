// Research: are 4h/8h/12h/24h/48h trades profitable with VIP0-minimised costs?
// Uses committed 15m cache in research/backtest/data (no network).
// Usage: node research/backtest/horizon-profitability.mjs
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

// Per-side fee assumptions. Binance USD-M VIP0: maker 0.02%, taker 0.05%; BNB -10%.
const FEES = {
  'current taker 0.05%': 0.0005,
  'VIP0 maker 0.02%': 0.0002,
  'VIP0 maker BNB-10% 0.018%': 0.00018,
  'VIP0 maker in / taker out 0.035%': 0.00035,
  'VIP0 maker in / taker out BNB 0.0315%': 0.000315,
  'VIP0 taker BNB-10% 0.045%': 0.00045
};
const SLIP = { crypto: 0.0002, tradfi: 0.0006 };
const COST_LIMIT = { crypto: 0.10, tradfi: 0.12 };
const HORIZONS = {
  4: { reach: { crypto: 1.16, tradfi: 0.89 }, rr: [0.4, 2.0] },
  8: { reach: { crypto: 1.66, tradfi: 1.35 }, rr: [0.6, 2.5] },
  12: { reach: { crypto: 2.99, tradfi: 2.65 }, rr: [0.8, 3.0] },
  24: { reach: { crypto: 2.99, tradfi: 2.65 }, rr: [0.8, 3.0] },
  48: { reach: { crypto: 4.28, tradfi: 3.97 }, rr: [0.8, 3.0] }
};
const PLAYBOOKS = ['TREND_PULLBACK', 'BREAKOUT_RETEST', 'MOMENTUM_BREAK'];

const readBars = (symbol) => {
  const file = path.join(DATA_DIR, `${symbol}.json`);
  if (!fs.existsSync(file)) return null;
  const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(cached.bars) ? cached.bars : null;
};
const round = (x, n = 4) => Number.isFinite(x) ? +x.toFixed(n) : null;
const costMin = (fee, universe) => (2 * fee / COST_LIMIT[universe]) * 100;
const summarize = (trades) => {
  const s = stats(trades);
  const ci = bootstrapCI(trades.map((t) => t.r), 1000);
  return {
    n: s.n,
    avgR: round(s.avgR),
    ci95: [round(ci[0]), round(ci[1])],
    winRate: round(s.winRate, 3),
    pf: round(s.pf, 3),
    tp1HitRate: round(trades.length ? trades.filter((t) => t.reason === 'tp2' || t.reason === 'be').length / trades.length : NaN, 3),
    slRate: round(s.slRate, 3),
    timeRate: round(s.timeRate, 3),
    perDay: round(s.n / days, 2)
  };
};
const bestFee = 'VIP0 maker BNB-10% 0.018%';

const rows = [];
for (const [hoursStr, spec] of Object.entries(HORIZONS)) {
  const hours = Number(hoursStr);
  const maxBars = hours * 4;
  for (const [feeName, fee] of Object.entries(FEES)) {
    const byUniverse = { crypto: [], tradfi: [] };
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
          const minStop = costMin(fee, universe);
          const reach = spec.reach[universe];
          if (stopPct < minStop || stopPct > reach) continue;
          if (stopPct < spec.rr[0] || stopPct > spec.rr[1]) continue;
          const i1 = idx1.get(Math.floor(sig.t / 3_600_000) * 3_600_000);
          const trend1 = i1 !== undefined && e20[i1] !== null && e50[i1] !== null
            ? (sig.side === 1 ? closes1[i1] > e20[i1] && e20[i1] > e50[i1] : closes1[i1] < e20[i1] && e20[i1] < e50[i1])
            : false;
          const hour = new Date(sig.t).getUTCHours();
          const atrPct = i1 !== undefined && a1[i1] ? (a1[i1] / closes1[i1]) * 100 : NaN;
          byUniverse[universe].push({
            ...trade, symbol, universe, playbook, oos: sig.t > splitT,
            trend1, trend4: ind.htf[sig.i] === sig.side,
            sessionOk: universe === 'tradfi' ? true : hour >= 7 && hour < 16,
            volOk: atrPct >= 0.4 && atrPct <= 2.5
          });
        }
      }
    }
    const all = [...byUniverse.crypto, ...byUniverse.tradfi];
    rows.push({
      horizon: hours, feeName,
      crypto: summarize(byUniverse.crypto),
      tradfi: summarize(byUniverse.tradfi),
      all: summarize(all),
      allOos: summarize(all.filter((t) => t.oos)),
      strictOos: summarize(all.filter((t) => t.oos && t.trend1 && t.trend4 && t.sessionOk && t.volOk)),
      bestPlaybookOos: Object.fromEntries(PLAYBOOKS.map((p) => [p, summarize(all.filter((t) => t.oos && t.playbook === p))]))
    });
  }
}

const positive = rows
  .filter((r) => r.allOos.n >= 30 && r.allOos.avgR > 0)
  .map((r) => ({ horizon: r.horizon, fee: r.feeName, universe: 'all', ...r.allOos }));
const best = rows
  .filter((r) => r.feeName === bestFee)
  .map((r) => ({ horizon: r.horizon, all: r.all, allOos: r.allOos, strictOos: r.strictOos, crypto: r.crypto, tradfi: r.tradfi }));

const output = {
  generatedAt: new Date().toISOString(), days, symbols: symbols.length,
  assumptions: {
    fees: FEES, slip: SLIP, costLimit: COST_LIMIT, reachAndRr: HORIZONS,
    note: 'Both entry and exit use the same fee in the engine; maker-in/taker-out is approximated by the average. Slippage is applied at entry only.'
  },
  rows, bestVip0MakerBnb: best, positiveOosCells: positive
};
fs.writeFileSync(path.join(OUT_DIR, 'horizon-profitability.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify({ bestVip0MakerBnb: best, positiveOosCells: positive }, null, 2));
