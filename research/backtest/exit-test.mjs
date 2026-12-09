// Sensitivity test: is the problem the entry, or the exit/cost geometry?
// Runs the same signals with three exit schemes, including "SL + time only"
// (no take-profit), which isolates raw directional edge from exit design.
import fs from 'node:fs';
import path from 'node:path';
import {
  PROD, getJson, load15m, aggregate, buildIndicators, detect, simulate,
  flowAllows, stats, PLAYBOOKS,
} from './lib/engine.mjs';

const DAYS = 240;
const OUT = path.resolve('research/backtest/out');
const EXITS = [
  { id: '1R/1.5R+BE', tp1R: 1, tp2R: 1.5 },
  { id: '2R/3R+BE', tp1R: 2, tp2R: 3 },
  { id: 'SL+time only', tp1R: 999, tp2R: 999 },
];
const COST = { fee: 0.0005, slip: 0.0002 };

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

const buckets = new Map();
const key = (pb, flow, hz, exit) => `${pb}|${flow}|${hz}|${exit}`;

for (const symbol of await universe()) {
  const bars15 = await load15m(symbol, DAYS);
  if (bars15.length < 12000) continue;
  const bars = aggregate(bars15, 3600000);
  const bars4h = aggregate(bars15, 4 * 3600000);
  const ind = buildIndicators(bars, bars4h, 4 * 3600000);
  const splitT = bars[Math.floor(bars.length * 0.7)].t;
  for (const pb of PLAYBOOKS) {
    const sigs = detect(pb, bars, ind);
    for (const flow of ['off', 'avg3']) {
      const filtered = sigs.filter((s) => flowAllows(flow, s.side, ind.flow1[s.i], ind.flow3[s.i]));
      for (const hz of [480, 1440]) {
        for (const ex of EXITS) {
          const cfg = { ...COST, ...ex, maxBars: Math.round(hz / 60) };
          let lastExit = -1;
          const k = key(pb, flow, hz, ex.id);
          let b = buckets.get(k);
          if (!b) { b = []; buckets.set(k, b); }
          for (const s of filtered) {
            if (s.i <= lastExit) continue;
            const tr = simulate(bars, s, cfg);
            if (!tr) continue;
            lastExit = tr.exitIdx;
            b.push({ r: tr.r, gross: tr.gross, feeR: tr.feeR, entryT: tr.entryT, splitT, reason: tr.reason });
          }
        }
      }
    }
  }
}

const rows = [];
for (const [k, trades] of buckets) {
  const [pb, flow, hz, exit] = k.split('|');
  const s = stats(trades);
  const oos = stats(trades.filter((t) => t.entryT >= t.splitT));
  const is = stats(trades.filter((t) => t.entryT < t.splitT));
  const gross = trades.reduce((a, t) => a + t.gross, 0) / trades.length;
  const fee = trades.reduce((a, t) => a + t.feeR, 0) / trades.length;
  const byDay = new Map();
  for (const t of trades) {
    const d = Math.floor(t.entryT / 86400000);
    byDay.set(d, (byDay.get(d) || 0) + t.r);
  }
  const dayRs = [...byDay.values()];
  const dayMean = dayRs.reduce((a, b) => a + b, 0) / dayRs.length;
  const daySd = Math.sqrt(dayRs.reduce((a, b) => a + (b - dayMean) ** 2, 0) / Math.max(1, dayRs.length - 1));
  const dayT = daySd > 0 ? dayMean / (daySd / Math.sqrt(dayRs.length)) : NaN;
  rows.push({ pb, flow, hz: Number(hz), exit, n: s.n, win: s.winRate, gross, fee, net: s.avgR, pf: s.pf, tp2: s.tp2Rate, sl: s.slRate, be: s.beRate, time: s.timeRate, isR: is.avgR, oosR: oos.avgR, dayT });
}
const num = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '');
rows.sort((a, b) => a.pb.localeCompare(b.pb) || a.flow.localeCompare(b.flow) || a.hz - b.hz || a.exit.localeCompare(b.exit));

const lines = [];
lines.push('# Exit-geometry sensitivity (crypto, 1h, 240d)');
lines.push('');
lines.push('Cùng tín hiệu entry, đổi cách thoát. "SL+time only" = không TP, chỉ SL và hết giờ: đo edge hướng của entry thuần.');
lines.push('');
lines.push('| Playbook | Flow | Horizon | Exit | N | Win | grossR | feeR | netR | IS R | OOS R | dayT | PF | TP2 | SL | BE | Time |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(`| ${r.pb} | ${r.flow} | ${r.hz} | ${r.exit} | ${r.n} | ${num(r.win * 100, 1)}% | ${num(r.gross)} | ${num(r.fee, 2)} | ${num(r.net)} | ${num(r.isR)} | ${num(r.oosR)} | ${num(r.dayT, 1)} | ${num(r.pf, 2)} | ${num(r.tp2 * 100, 1)}% | ${num(r.sl * 100, 1)}% | ${num(r.be * 100, 1)}% | ${num(r.time * 100, 1)}% |`);
}
fs.writeFileSync(path.join(OUT, 'exit-test.md'), lines.join('\n'));
fs.writeFileSync(path.join(OUT, 'exit-test.csv'), ['pb,flow,hz,exit,n,win,gross,fee,net,isR,oosR,dayT,pf,tp2,sl,be,time'].concat(rows.map((r) => [r.pb, r.flow, r.hz, r.exit, r.n, num(r.win, 4), num(r.gross, 4), num(r.fee, 4), num(r.net, 4), num(r.isR, 4), num(r.oosR, 4), num(r.dayT, 4), num(r.pf, 4), num(r.tp2, 4), num(r.sl, 4), num(r.be, 4), num(r.time, 4)].join(','))).join('\n'));

console.log('| Playbook | Flow | H | Exit | N | Win | grossR | feeR | netR | OOS R | dayT |');
for (const r of rows) console.log(`| ${r.pb} | ${r.flow} | ${r.hz} | ${r.exit} | ${r.n} | ${num(r.win * 100, 1)}% | ${num(r.gross)} | ${num(r.fee, 2)} | ${num(r.net)} | ${num(r.oosR)} | ${num(r.dayT, 1)} |`);
