// Matrix backtest: playbook x timeframe x flow-gate x horizon.
// Usage: node research/backtest/run.mjs [--days=240] [--limit=18] [--universe=both]
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  PROD, getJson, load15m, aggregate, buildIndicators, detect, simulate,
  flowAllows, stats, PLAYBOOKS,
} from './lib/engine.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const DAYS = Number(args.days ?? 240);
const LIMIT = Number(args.limit ?? 18);
const UNIVERSE_ARG = args.universe ?? 'both';

const TF = { '15m': 900000, '1h': 3600000 };
const HORIZONS = { '15m': [120, 240, 480], '1h': [240, 480, 1440] };
const FLOWS = ['off', 'bar', 'avg3'];
const COST = { crypto: { fee: 0.0005, slip: 0.0002 }, tradfi: { fee: 0.0006, slip: 0.0006 } };
const OUT_DIR = path.resolve('research/backtest/out');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function pickUniverse() {
  const [ex, t24] = await Promise.all([
    getJson(`${PROD}/fapi/v1/exchangeInfo`),
    getJson(`${PROD}/fapi/v1/ticker/24hr`),
  ]);
  const qv = new Map(t24.map((t) => [t.symbol, +t.quoteVolume || 0]));
  const stable = new Set(['USDC', 'FDUSD', 'TUSD', 'BUSD', 'DAI', 'USDP', 'EUR', 'AEUR']);
  const now = Date.now();
  const pick = (type, n, minAgeDays) => ex.symbols
    .filter((s) => s.contractType === type && s.status === 'TRADING' && s.quoteAsset === 'USDT' && !stable.has(s.baseAsset))
    .filter((s) => !minAgeDays || (s.onboardDate && now - s.onboardDate >= minAgeDays * 86400000))
    .map((s) => ({ symbol: s.symbol, qv: qv.get(s.symbol) || 0 }))
    .filter((s) => s.qv > 0)
    .sort((a, b) => b.qv - a.qv)
    .slice(0, n)
    .map((s) => s.symbol);
  return {
    // crypto: only contracts with >=400 days of history, so every symbol covers the window
    crypto: pick('PERPETUAL', LIMIT, 400),
    // tradfi perps launched in 2026; require >=150 days so the OOS split is meaningful
    tradfi: pick('TRADIFI_PERPETUAL', Math.min(12, LIMIT), 150),
  };
}

const cells = new Map();
const meta = {
  startedAt: new Date().toISOString(), days: DAYS, cost: COST,
  dataEnv: process.env.DATA_ENV || 'prod', execEnv: process.env.EXEC_ENV || 'demo',
  symbols: {}, ranges: {}
};

function cellKey(universe, tf, playbook, flow, horizon) {
  return `${universe}|${tf}|${playbook}|${flow}|${horizon}`;
}

function addTrade(key, trade, universe, oos, symbol, flowAligned) {
  let c = cells.get(key);
  if (!c) {
    c = { key, universe, trades: [], symbols: new Map() };
    cells.set(key, c);
  }
  c.trades.push({
    r: trade.r, gross: trade.gross, entryT: trade.entryT, oos, reason: trade.reason,
    distPct: trade.distPct, feeR: trade.feeR, flowAligned,
  });
  let arr = c.symbols.get(symbol);
  if (!arr) { arr = []; c.symbols.set(symbol, arr); }
  arr.push(trade.r);
}

async function runSymbol(universe, symbol) {
  const bars15 = await load15m(symbol, DAYS);
  if (bars15.length < 600) {
    meta.symbols[symbol] = { universe, bars: bars15.length, skipped: true };
    return;
  }
  const bars4h = aggregate(bars15, 4 * 3600000);
  meta.symbols[symbol] = {
    universe,
    bars: bars15.length,
    from: new Date(bars15[0].t).toISOString(),
    to: new Date(bars15[bars15.length - 1].t).toISOString(),
  };
  meta.ranges[universe] = meta.ranges[universe] || { from: bars15[0].t, to: bars15[bars15.length - 1].t };
  meta.ranges[universe].from = Math.min(meta.ranges[universe].from, bars15[0].t);
  meta.ranges[universe].to = Math.max(meta.ranges[universe].to, bars15[bars15.length - 1].t);

  const cost = COST[universe];
  for (const tf of Object.keys(TF)) {
    const bars = tf === '15m' ? bars15 : aggregate(bars15, 3600000);
    if (bars.length < 400) continue;
    const ind = buildIndicators(bars, bars4h, 4 * 3600000);
    const splitT = bars[Math.floor(bars.length * 0.7)].t;
    const tfMin = TF[tf] / 60000;

    for (const pb of PLAYBOOKS) {
      const sigs = detect(pb, bars, ind);
      if (!sigs.length) continue;
      for (const flow of FLOWS) {
        const filtered = sigs.filter((s) => flowAllows(flow, s.side, ind.flow1[s.i], ind.flow3[s.i]));
        if (!filtered.length) continue;
        for (const hz of HORIZONS[tf]) {
          const key = cellKey(universe, tf, pb, flow, hz);
          const cfg = { fee: cost.fee, slip: cost.slip, tp1R: 1, tp2R: 1.5, maxBars: Math.round(hz / tfMin) };
          let lastExit = -1;
          for (const s of filtered) {
            if (s.i <= lastExit) continue; // one position per symbol at a time
            const tr = simulate(bars, s, cfg);
            if (!tr) continue;
            lastExit = tr.exitIdx;
            addTrade(key, tr, universe, tr.entryT >= splitT, symbol, flowAllows('avg3', s.side, ind.flow1[s.i], ind.flow3[s.i]));
          }
        }
      }
    }
  }
}

function summarize(cell) {
  const all = stats(cell.trades);
  const is = stats(cell.trades.filter((t) => !t.oos));
  const oos = stats(cell.trades.filter((t) => t.oos));
  const aligned = stats(cell.trades.filter((t) => t.flowAligned));
  const nonAligned = stats(cell.trades.filter((t) => !t.flowAligned));
  const symMeans = [];
  for (const [, rs] of cell.symbols) {
    if (rs.length < 8) continue;
    symMeans.push(rs.reduce((a, b) => a + b, 0) / rs.length);
  }
  const posSym = symMeans.filter((m) => m > 0).length;
  const meanFeeR = cell.trades.reduce((a, t) => a + t.feeR, 0) / cell.trades.length;
  const meanDistPct = cell.trades.reduce((a, t) => a + t.distPct, 0) / cell.trades.length;
  const grossAvgR = cell.trades.reduce((a, t) => a + t.gross, 0) / cell.trades.length;

  // Cluster by UTC day: trades across symbols are correlated, so daily R is the
  // honest unit of independence for significance testing.
  const byDay = new Map();
  for (const t of cell.trades) {
    const d = Math.floor(t.entryT / 86400000);
    byDay.set(d, (byDay.get(d) || 0) + t.r);
  }
  const dayRs = [...byDay.values()];
  const dayMean = dayRs.length ? dayRs.reduce((a, b) => a + b, 0) / dayRs.length : NaN;
  const daySd = dayRs.length > 1 ? Math.sqrt(dayRs.reduce((a, b) => a + (b - dayMean) ** 2, 0) / (dayRs.length - 1)) : NaN;
  const dayTstat = dayRs.length > 2 && daySd > 0 ? dayMean / (daySd / Math.sqrt(dayRs.length)) : NaN;

  return {
    ...all, isN: is.n, isAvgR: is.avgR, oosN: oos.n, oosAvgR: oos.avgR, oosWin: oos.winRate,
    nsym: symMeans.length, posSym, meanFeeR, meanDistPct, grossAvgR,
    alN: aligned.n, alAvgR: aligned.avgR, naN: nonAligned.n, naAvgR: nonAligned.avgR,
    days: dayRs.length, dayTstat,
  };
}

const { crypto, tradfi } = await pickUniverse();
const universes = UNIVERSE_ARG === 'crypto' ? { crypto } : UNIVERSE_ARG === 'tradfi' ? { tradfi } : { crypto, tradfi };
console.log('UNIVERSE', JSON.stringify({ crypto: crypto.length, tradfi: tradfi.length, days: DAYS }));

for (const [universe, list] of Object.entries(universes)) {
  for (const symbol of list) {
    const t0 = Date.now();
    try {
      await runSymbol(universe, symbol);
      console.log(`ok ${universe} ${symbol} ${Date.now() - t0}ms`);
    } catch (e) {
      console.log(`ERR ${universe} ${symbol}: ${e.message}`);
    }
  }
}

const rows = [];
for (const cell of cells.values()) {
  const [universe, tf, playbook, flow, horizon] = cell.key.split('|');
  const s = summarize(cell);
  rows.push({
    universe, tf, playbook, flow, horizon: Number(horizon),
    n: s.n, win: s.winRate, avgR: s.avgR, grossAvgR: s.grossAvgR, pf: s.pf, maxDD: s.maxDD,
    tp2: s.tp2Rate, sl: s.slRate, be: s.beRate, time: s.timeRate,
    tstat: s.tstat, ciLo: s.ciLo, ciHi: s.ciHi,
    isN: s.isN, isAvgR: s.isAvgR, oosN: s.oosN, oosAvgR: s.oosAvgR, oosWin: s.oosWin,
    nsym: s.nsym, posSym: s.posSym, feeR: s.meanFeeR, distPct: s.meanDistPct,
    alN: s.alN, alAvgR: s.alAvgR, naN: s.naN, naAvgR: s.naAvgR,
    days: s.days, dayTstat: s.dayTstat,
  });
}
rows.sort((a, b) => b.avgR - a.avgR);

const num = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '');
const csvHead = ['universe', 'tf', 'playbook', 'flow', 'horizon', 'n', 'win', 'avgR', 'grossAvgR', 'pf', 'maxDD', 'tp2', 'sl', 'be', 'time', 'tstat', 'ciLo', 'ciHi', 'isN', 'isAvgR', 'oosN', 'oosAvgR', 'oosWin', 'nsym', 'posSym', 'feeR', 'distPct', 'alN', 'alAvgR', 'naN', 'naAvgR', 'days', 'dayTstat'];
const csv = [csvHead.join(',')].concat(rows.map((r) => csvHead.map((k) => {
  const v = r[k];
  return typeof v === 'number' ? (Number.isFinite(v) ? v.toFixed(4) : '') : v;
}).join(','))).join('\n');
fs.writeFileSync(path.join(OUT_DIR, 'matrix.csv'), csv);
// Provenance: hash the (symbol, universe) set used by this run, not just symbol names.
meta.universeHash = createHash('sha256').update(
  Object.entries(meta.symbols).sort(([a], [b]) => a.localeCompare(b)).map(([symbol, info]) => `${symbol}:${info.universe}`).join('|')
).digest('hex');
fs.writeFileSync(path.join(OUT_DIR, 'meta.json'), JSON.stringify(meta, null, 2));

// ---------- report ----------
const byKey = (u, tf, pb, flow, hz) => rows.find((r) => r.universe === u && r.tf === tf && r.playbook === pb && r.flow === flow && r.horizon === hz);
const main = rows.filter((r) => r.n >= 150).sort((a, b) => b.oosAvgR - a.oosAvgR);
const fmt = (r) => `| ${r.universe} | ${r.tf} | ${r.playbook} | ${r.flow} | ${r.horizon} | ${r.n} | ${num(r.win * 100, 1)}% | ${num(r.grossAvgR)} | ${num(r.avgR)} | ${num(r.oosAvgR)} | ${num(r.pf, 2)} | ${num(r.dayTstat, 1)} | ${r.posSym}/${r.nsym} |`;

const lines = [];
lines.push('# Backtest ma trận entry methods — báo cáo tự sinh', '');
lines.push(`- Sinh lúc: ${meta.startedAt}`);
lines.push(`- Dữ liệu: Binance USDⓈ-M futures, nến 15m, ${DAYS} ngày (tổng hợp 1h/4h từ 15m).`);
lines.push(`- Chi phí: crypto fee ${COST.crypto.fee * 100}%/side + slip ${COST.crypto.slip * 100}%; tradfi fee ${COST.tradfi.fee * 100}%/side + slip ${COST.tradfi.slip * 100}%.`);
lines.push(`- Exit cố định: TP1 = 1R (50%), TP2 = 1.5R (50%), SL-first khi 1 nến chạm cả hai, time stop theo horizon.`);
lines.push(`- Entry: giá mở cửa nến kế tiếp sau tín hiệu (không look-ahead). 1 vị thế/symbol.`);
lines.push(`- IS/OOS: 70% đầu / 30% cuối theo thời gian từng symbol.`);
lines.push(`- Universe: crypto ${crypto.length} symbol, tradfi ${tradfi.length} symbol (top volume).`);
lines.push('');
lines.push('## 1. Bảng chính (n ≥ 150, sắp theo OOS avgR)');
lines.push('');
lines.push('| Universe | TF | Playbook | Flow | Horizon | N | Win | grossR | avgR | OOS avgR | PF | dayT | Sym+ |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of main.slice(0, 25)) lines.push(fmt(r));
lines.push('');
lines.push('### Tệ nhất (n ≥ 150)');
lines.push('');
lines.push('| Universe | TF | Playbook | Flow | Horizon | N | Win | grossR | avgR | OOS avgR | PF | dayT | Sym+ |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of main.slice(-10).reverse()) lines.push(fmt(r));
lines.push('');

lines.push('## 2. Tác động của flow gate (off vs avg3)');
lines.push('');
lines.push('| Universe | TF | Playbook | Horizon | avgR off | avgR avg3 | Δ | OOS off | OOS avg3 |');
lines.push('|---|---|---|---|---|---|---|---|---|');
for (const u of Object.keys(universes)) {
  for (const tf of Object.keys(TF)) {
    for (const pb of PLAYBOOKS) {
      for (const hz of HORIZONS[tf]) {
        const off = byKey(u, tf, pb, 'off', hz);
        const on = byKey(u, tf, pb, 'avg3', hz);
        if (!off || !on || off.n < 100 || on.n < 60) continue;
        const d = on.avgR - off.avgR;
        lines.push(`| ${u} | ${tf} | ${pb} | ${hz} | ${num(off.avgR)} | ${num(on.avgR)} | ${d >= 0 ? '+' : ''}${num(d)} | ${num(off.oosAvgR)} | ${num(on.oosAvgR)} |`);
      }
    }
  }
}
lines.push('');

lines.push('## 3. Flow alignment: có xác nhận vs không (trên cùng tập tín hiệu, flow=off)');
lines.push('');
lines.push('Cùng một tín hiệu, tách theo việc taker buy/sell 3 nến có thuận hướng hay không. Đây là phép so sánh sạch nhất cho câu hỏi "volume có cho biết sức mua/bán không".');
lines.push('');
lines.push('| Universe | TF | Playbook | Horizon | N aligned | avgR aligned | N non | avgR non | Δ | Welch t |');
lines.push('|---|---|---|---|---|---|---|---|---|---|');
for (const u of Object.keys(universes)) {
  for (const tf of Object.keys(TF)) {
    for (const pb of PLAYBOOKS) {
      for (const hz of HORIZONS[tf]) {
        const r = byKey(u, tf, pb, 'off', hz);
        if (!r || r.alN < 80 || r.naN < 80) continue;
        const d = r.alAvgR - r.naAvgR;
        // Welch t from per-group sd recovered via CI width is not exact; recompute from raw cells below.
        const cell = cells.get(`${u}|${tf}|${pb}|off|${hz}`);
        const gA = cell.trades.filter((t) => t.flowAligned).map((t) => t.r);
        const gB = cell.trades.filter((t) => !t.flowAligned).map((t) => t.r);
        const ms = (a) => {
          const m = a.reduce((x, y) => x + y, 0) / a.length;
          const v = a.length > 1 ? a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1) : 0;
          return { m, v };
        };
        const sA = ms(gA);
        const sB = ms(gB);
        const se = Math.sqrt(sA.v / gA.length + sB.v / gB.length);
        const tWelch = se > 0 ? d / se : NaN;
        lines.push(`| ${u} | ${tf} | ${pb} | ${hz} | ${r.alN} | ${num(r.alAvgR)} | ${r.naN} | ${num(r.naAvgR)} | ${d >= 0 ? '+' : ''}${num(d)} | ${num(tWelch, 2)} |`);
      }
    }
  }
}
lines.push('');

lines.push('## 4. Theo playbook (flow=avg3, horizon 240m)');
lines.push('');
lines.push('| Universe | TF | Playbook | N | Win | grossR | avgR | OOS avgR | PF | dayT | Fee drag (R) | Stop width |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const u of Object.keys(universes)) {
  for (const tf of Object.keys(TF)) {
    for (const pb of PLAYBOOKS) {
      const r = byKey(u, tf, pb, 'avg3', 240);
      if (!r) continue;
      lines.push(`| ${u} | ${tf} | ${pb} | ${r.n} | ${num(r.win * 100, 1)}% | ${num(r.grossAvgR)} | ${num(r.avgR)} | ${num(r.oosAvgR)} | ${num(r.pf, 2)} | ${num(r.dayTstat, 1)} | ${num(r.feeR, 2)} | ${num(r.distPct * 100, 2)}% |`);
    }
  }
}
lines.push('');

lines.push('## 5. Kiểm định độ bền');
const eligible = rows.filter((r) => r.n >= 150);
const profitable = eligible.filter((r) => r.avgR > 0);
const survived = profitable.filter((r) => r.oosAvgR > 0);
const grossPositive = eligible.filter((r) => r.grossAvgR > 0);
const strict = eligible.filter((r) => r.avgR > 0 && r.oosAvgR > 0 && r.dayTstat > 2 && r.posSym / Math.max(1, r.nsym) >= 0.6);
lines.push('');
lines.push(`- Ô có n ≥ 150: **${eligible.length}**.`);
lines.push(`- Ô có grossR > 0 (trước phí): **${grossPositive.length}**.`);
lines.push(`- Ô có avgR > 0 (sau phí, full sample): **${profitable.length}**.`);
lines.push(`- Trong số đó, OOS vẫn > 0: **${survived.length}** (${num((survived.length / Math.max(1, profitable.length)) * 100, 1)}%).`);
lines.push(`- Ô có CI95 dưới > 0: **${eligible.filter((r) => r.ciLo > 0).length}**.`);
lines.push(`- Ô qua cả 4 cổng (avgR>0, OOS>0, dayT>2, ≥60% symbol dương): **${strict.length}**.`);
lines.push('');
if (strict.length) {
  lines.push('| Universe | TF | Playbook | Flow | Horizon | N | avgR | OOS | dayT | Sym+ |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of strict) lines.push(`| ${r.universe} | ${r.tf} | ${r.playbook} | ${r.flow} | ${r.horizon} | ${r.n} | ${num(r.avgR)} | ${num(r.oosAvgR)} | ${num(r.dayTstat, 1)} | ${r.posSym}/${r.nsym} |`);
  lines.push('');
}
lines.push('');

fs.writeFileSync(path.join(OUT_DIR, 'report.md'), lines.join('\n'));

console.log(`\nCELLS=${rows.length}`);
console.log('TOP5');
for (const r of main.slice(0, 5)) console.log(`${r.universe} ${r.tf} ${r.playbook} ${r.flow} h=${r.horizon} n=${r.n} avgR=${num(r.avgR)} oos=${num(r.oosAvgR)} pf=${num(r.pf, 2)} win=${num(r.win * 100, 1)}%`);
console.log('BOTTOM3');
for (const r of main.slice(-3)) console.log(`${r.universe} ${r.tf} ${r.playbook} ${r.flow} h=${r.horizon} n=${r.n} avgR=${num(r.avgR)} oos=${num(r.oosAvgR)}`);
console.log('OUT', OUT_DIR);
