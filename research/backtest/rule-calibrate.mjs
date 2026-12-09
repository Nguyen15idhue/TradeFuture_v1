// Rule calibration: which gate sets actually work, per horizon and asset class.
// Trade-level dataset from cached 15m bars; closed-bar features only.
import fs from 'node:fs';
import path from 'node:path';
import {
  load15m, aggregate, buildIndicators, detect, simulate, PLAYBOOKS,
} from './lib/engine.mjs';

const OUT = path.resolve('research/backtest/out');
const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'));
const symbols = Object.entries(meta.symbols).filter(([, v]) => !v.skipped).map(([s, v]) => ({ symbol: s, cls: v.universe }));
const HORIZONS = [2, 4, 8, 24, 48];
const COST = { crypto: { fee: 0.0005, slip: 0.0002 }, tradfi: { fee: 0.0006, slip: 0.0006 } };

const emaArr = (v, p) => { const out = new Array(v.length).fill(null); if (v.length < p) return out; const k = 2 / (p + 1); let e = v.slice(0, p).reduce((a, b) => a + b, 0) / p; out[p - 1] = e; for (let i = p; i < v.length; i++) { e = v[i] * k + e * (1 - k); out[i] = e; } return out; };
const atrArr = (b, p = 14) => { const out = new Array(b.length).fill(null); let s = 0; for (let i = 1; i < b.length; i++) { const tr = Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c)); if (i <= p) { s += tr; if (i === p) out[i] = s / p; } else out[i] = (out[i - 1] * (p - 1) + tr) / p; } return out; };

// BTC/ETH context maps
const ctxMap = (bars) => { const m = new Map(); for (const b of bars) m.set(b.t, b.c); return m; };
const btc = ctxMap(aggregate(await load15m('BTCUSDT', 240), 3600000));
const eth = ctxMap(aggregate(await load15m('ETHUSDT', 240), 3600000));
const chg4 = (m, t) => { const a = m.get(t), b = m.get(t - 3 * 3600000); return a && b ? (a / b - 1) * 100 : 0; };

const rows = [];
for (const { symbol, cls } of symbols) {
  const bars15 = await load15m(symbol, 240);
  if (bars15.length < 12000) continue;
  const bars = aggregate(bars15, 3600000);
  const bars4h = aggregate(bars15, 4 * 3600000);
  const ind = buildIndicators(bars, bars4h, 4 * 3600000);
  const e20_4 = emaArr(bars4h.map((b) => b.c), 20);
  const a4 = atrArr(bars4h);
  const map4 = new Map();
  for (let k = 0; k < bars4h.length; k++) map4.set(bars4h[k].t, { e20: e20_4[k], a4: a4[k] });
  const splitT = bars[Math.floor(bars.length * 0.7)].t;
  const cost = COST[cls];

  for (const pb of PLAYBOOKS) {
    const sigs = detect(pb, bars, ind);
    let lastExit = -1;
    for (const s of sigs) {
      if (s.i <= lastExit) continue;
      const base = simulate(bars, s, { ...cost, tp1R: 1, tp2R: 2, maxBars: 48 });
      if (!base) continue;
      lastExit = base.exitIdx;

      const i = s.i;
      const bar = bars[i];
      const entry = bars[i + 1].o * (1 + s.side * cost.slip);
      const dist = Math.abs(entry - s.sl);
      const distPct = dist / entry;
      if (!(distPct > 0)) continue;
      const long = s.side === 1;
      const pos = (bar.c - ind.ll20[i]) / Math.max(1e-12, ind.hh20[i] - ind.ll20[i]);
      const bucket = Math.floor(bar.t / (4 * 3600000)) * (4 * 3600000);
      const m4 = map4.get(bucket - 4 * 3600000) || { e20: null, a4: null };
      const feeR = (cls === 'crypto' ? 0.0009 : 0.0012) / distPct;
      const hour = new Date(bar.t).getUTCHours() + new Date(bar.t).getUTCMinutes() / 60;
      const bc = chg4(btc, bar.t), ec = chg4(eth, bar.t);
      const f3 = ind.flow3[i], f1 = ind.flow1[i];

      const gates = {
        trend4: ind.htf[i] === s.side,
        trend1: long ? bar.c > ind.ema20[i] && ind.ema20[i] > ind.ema50[i] : bar.c < ind.ema20[i] && ind.ema20[i] < ind.ema50[i],
        loc: long ? pos <= 0.65 || bar.c > ind.hh20[i] : pos >= 0.35 || bar.c < ind.ll20[i],
        mag0: m4.e20 == null ? false : long ? s.sl < m4.e20 : s.sl > m4.e20,
        mag03: m4.e20 == null ? false : long ? s.sl < m4.e20 - 0.3 * m4.a4 : s.sl > m4.e20 + 0.3 * m4.a4,
        trig: long ? bar.c > bar.o : bar.c < bar.o,
        flow3: long ? f3 >= 0.55 : f3 <= 0.45,
        flow1: long ? f1 >= 0.55 : f1 <= 0.45,
        corr: long ? bc > -0.3 && ec > -0.3 : bc < 0.3 && ec < 0.3,
        cost: feeR < 0.10,
        vol: (ind.atr14[i] / bar.c) * 100 >= 0.4 && (ind.atr14[i] / bar.c) * 100 <= 2.5,
        sess: cls === 'crypto' ? hour >= 7 && hour < 16 : hour >= 14.5 && hour <= 21,
        rr: distPct >= 0.004 && distPct <= 0.02,
      };

      const r = {};
      for (const H of HORIZONS) {
        const tr = simulate(bars, s, { ...cost, tp1R: 1, tp2R: 2, maxBars: H });
        r[H] = tr ? tr.r : null;
      }
      rows.push({ cls, symbol, pb, side: s.side, t: bar.t, oos: bar.t >= splitT, distPct, feeR, gates, r });
    }
  }
  console.log(`ok ${symbol} rows=${rows.length}`);
}

const GATES = ['trend4', 'trend1', 'loc', 'mag0', 'mag03', 'trig', 'flow3', 'flow1', 'corr', 'cost', 'vol', 'sess', 'rr'];
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1)); };

const report = {};
const table = [];
for (const cls of ['crypto', 'tradfi']) {
  report[cls] = {};
  for (const pb of PLAYBOOKS) {
    report[cls][pb] = {};
    for (const H of HORIZONS) {
      const all = rows.filter((x) => x.cls === cls && x.pb === pb && x.r[H] != null);
      if (all.length < 150) continue;
      const isAll = all.filter((x) => !x.oos), oosAll = all.filter((x) => x.oos);
      const baseIS = mean(isAll.map((x) => x.r[H]));
      const baseOOS = mean(oosAll.map((x) => x.r[H]));

      const uni = GATES.map((g) => {
        const on = all.filter((x) => x.gates[g]);
        const off = all.filter((x) => !x.gates[g]);
        const avgOn = on.length ? mean(on.map((x) => x.r[H])) : null;
        const avgOff = off.length ? mean(off.map((x) => x.r[H])) : null;
        return { gate: g, nOn: on.length, avgOn, avgOff, delta: avgOn != null && avgOff != null ? avgOn - avgOff : null };
      }).filter((u) => u.nOn >= 100 && u.avgOn != null);

      let cur = [];
      let curIS = baseIS;
      const steps = [];
      for (let step = 0; step < 3; step++) {
        let best = null;
        for (const g of GATES) {
          if (cur.includes(g)) continue;
          const set = [...cur, g];
          const sub = isAll.filter((x) => set.every((k) => x.gates[k]));
          if (sub.length < 150) continue;
          const v = mean(sub.map((x) => x.r[H]));
          if (!best || v > best.v) best = { g, v, n: sub.length, set };
        }
        if (!best || best.v < curIS + 0.02) break;
        cur = best.set; curIS = best.v; steps.push({ add: best.g, isN: best.n, isAvgR: +best.v.toFixed(3) });
      }
      const oosSet = oosAll.filter((x) => cur.every((k) => x.gates[k]));
      const allSet = all.filter((x) => cur.every((k) => x.gates[k]));
      const symMeans = {};
      for (const x of allSet) { (symMeans[x.symbol] ||= []).push(x.r[H]); }
      const symPos = Object.values(symMeans).filter((a) => a.length >= 8 && mean(a) > 0).length;
      const symN = Object.values(symMeans).filter((a) => a.length >= 8).length;

      const rec = {
        n: all.length,
        baseIS: +baseIS.toFixed(3), baseOOS: +baseOOS.toFixed(3),
        uni: uni.map((u) => ({
          gate: u.gate, n: u.nOn,
          avgOn: u.avgOn != null ? +u.avgOn.toFixed(3) : null,
          avgOff: u.avgOff != null ? +u.avgOff.toFixed(3) : null,
          delta: u.delta != null ? +u.delta.toFixed(3) : null,
        })).sort((a, b) => (b.delta ?? -9) - (a.delta ?? -9)),
        steps,
        chosen: cur,
        chosenN: allSet.length,
        chosenIS: allSet.length ? +mean(allSet.filter((x) => !x.oos).map((x) => x.r[H])).toFixed(3) : null,
        chosenOOS: oosSet.length ? +mean(oosSet.map((x) => x.r[H])).toFixed(3) : null,
        chosenOOSn: oosSet.length,
        symPos, symN,
        allGatesN: all.filter((x) => GATES.every((k) => x.gates[k])).length,
      };
      report[cls][pb][H] = rec;
      table.push({ cls, pb, H, ...rec });
    }
  }
}

fs.writeFileSync(path.join(OUT, 'rule-calibration.json'), JSON.stringify({ at: new Date().toISOString(), rows: rows.length, horizons: HORIZONS, report }, null, 2));

console.log('\nROWS=' + rows.length);
console.log('| class | playbook | H | n | baseIS | baseOOS | chosen | nSel | IS | OOS | oosN | sym+ |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of table.sort((a, b) => (b.chosenOOS ?? -9) - (a.chosenOOS ?? -9))) {
  console.log(`| ${r.cls} | ${r.pb} | ${r.H}h | ${r.n} | ${r.baseIS} | ${r.baseOOS} | ${r.chosen.join('+') || '-'} | ${r.chosenN} | ${r.chosenIS} | ${r.chosenOOS} | ${r.chosenOOSn} | ${r.symPos}/${r.symN} |`);
}
