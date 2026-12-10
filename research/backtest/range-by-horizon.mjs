// Empirical reachable range by horizon, per asset class.
// Answers: "TP 1R có khả năng chạm trong h giờ không?"
import fs from 'node:fs';
import path from 'node:path';
import { load15m, aggregate } from './lib/engine.mjs';

const OUT = path.resolve('research/backtest/out');
const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
const symbols = Object.entries(meta.symbols).filter(([, v]) => !v.skipped).map(([s, v]) => ({ symbol: s, cls: v.universe }));
const H = [2, 4, 8, 12, 24, 48];

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const byClass = { crypto: {}, tradfi: {} };
for (const c of Object.keys(byClass)) for (const h of H) byClass[c][h] = [];

const atrPct = { crypto: [], tradfi: [] };
for (const { symbol, cls } of symbols) {
  const b15 = await load15m(symbol, 240);
  if (b15.length < 5000) continue;
  const bars = aggregate(b15, 3600000);
  const c = bars.map((x) => x.c);
  // ATR1h%
  const tr = [];
  for (let i = 1; i < bars.length; i++) tr.push(Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - bars[i - 1].c), Math.abs(bars[i].l - bars[i - 1].c)));
  const a = tr.slice(-500).reduce((x, y) => x + y, 0) / Math.min(500, tr.length);
  atrPct[cls].push((a / c.at(-1)) * 100);

  for (const h of H) {
    for (let i = 0; i + h < c.length; i++) byClass[cls][h].push(Math.abs(c[i + h] / c[i] - 1) * 100);
  }
}

const out = { at: new Date().toISOString(), atr1hPct: {}, table: {} };
for (const c of Object.keys(byClass)) {
  out.atr1hPct[c] = { p50: +pct(atrPct[c], 0.5).toFixed(2), p75: +pct(atrPct[c], 0.75).toFixed(2) };
  out.table[c] = {};
  for (const h of H) {
    const a = byClass[c][h];
    out.table[c][h] = {
      p50: +pct(a, 0.5).toFixed(2),
      p75: +pct(a, 0.75).toFixed(2),
      p90: +pct(a, 0.9).toFixed(2),
      // target caps from PLAN §10.7
      tp1Max: +(0.7 * pct(a, 0.75)).toFixed(2),
      tp2Max: +pct(a, 0.9).toFixed(2),
    };
  }
}
fs.writeFileSync(path.join(OUT, 'range-by-horizon.json'), JSON.stringify(out, null, 2));
console.log('ATR1h%=' + JSON.stringify(out.atr1hPct));
for (const c of Object.keys(out.table)) {
  console.log('\n' + c);
  console.log('| h | P50 | P75 | P90 | TP1 max (0.7xP75) | TP2 max (P90) |');
  for (const h of H) {
    const r = out.table[c][h];
    console.log(`| ${h}h | ${r.p50}% | ${r.p75}% | ${r.p90}% | ${r.tp1Max}% | ${r.tp2Max}% |`);
  }
}
