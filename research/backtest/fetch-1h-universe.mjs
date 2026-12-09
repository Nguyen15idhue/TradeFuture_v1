// Fetch 1h bars for the top-N symbols of the real >=30M USDT universe.
// Cache: research/backtest/data/<SYMBOL>_1h.json (gitignored with the rest of data/).
// Usage: node research/backtest/fetch-1h-universe.mjs [limit]
import fs from 'node:fs';
import path from 'node:path';
import { PROD, getJson } from './lib/engine.mjs';

const LIMIT = Number(process.argv[2] || 250);
const DAYS = 240;
const STEP = 3_600_000;
const DATA_DIR = path.resolve('research/backtest/data');
const OUT_DIR = path.resolve('research/backtest/out');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const [info, tickers] = await Promise.all([
  getJson(`${PROD}/fapi/v1/exchangeInfo`),
  getJson(`${PROD}/fapi/v1/ticker/24hr`)
]);
const qv = new Map(tickers.map((t) => [t.symbol, +t.quoteVolume || 0]));
const now = Date.now();
const minOnboard = now - 30 * 86_400_000;
const allowed = new Set(['PERPETUAL', 'TRADIFI_PERPETUAL']);
const universe = info.symbols
  .filter((s) => allowed.has(s.contractType) && s.status === 'TRADING' && s.quoteAsset === 'USDT')
  .filter((s) => s.onboardDate > 0 && s.onboardDate <= minOnboard)
  .map((s) => ({
    symbol: s.symbol,
    contractType: s.contractType,
    qv24h: qv.get(s.symbol) || 0
  }))
  .filter((s) => s.qv24h >= 30_000_000)
  .sort((a, b) => b.qv24h - a.qv24h);
const sample = universe.slice(0, LIMIT);
fs.writeFileSync(path.join(OUT_DIR, 'universe-sample.json'), JSON.stringify({
  generatedAt: new Date().toISOString(), totalUniverse: universe.length, sampleSize: sample.length, symbols: sample
}, null, 2));
console.log(`universe=${universe.length} sample=${sample.length}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cached = (symbol) => {
  const file = path.join(DATA_DIR, `${symbol}_1h.json`);
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j.savedAt > now - 12 * STEP && j.days >= DAYS && Array.isArray(j.bars) && j.bars.length > 1000) return j.bars;
  } catch { /* refetch */ }
  return null;
};

let done = 0;
const queue = [...sample];
async function worker() {
  while (queue.length) {
    const item = queue.shift();
    if (cached(item.symbol)) { done++; continue; }
    const start = now - DAYS * 86_400_000;
    const out = new Map();
    let from = start;
    for (let guard = 0; guard < 20 && from < now; guard++) {
      const rows = await getJson(`${PROD}/fapi/v1/klines?symbol=${item.symbol}&interval=1h&startTime=${from}&endTime=${now}&limit=1500`);
      if (!Array.isArray(rows) || !rows.length) break;
      for (const r of rows) {
        out.set(r[0], { t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5], qv: +r[7], n: +r[8], tbb: +r[9], tbq: +r[10] });
      }
      const lastT = rows[rows.length - 1][0];
      if (lastT <= from) break;
      from = lastT + STEP;
      if (rows.length < 1500) break;
      await sleep(30);
    }
    const bars = [...out.values()].sort((a, b) => a.t - b.t);
    fs.writeFileSync(path.join(DATA_DIR, `${item.symbol}_1h.json`), JSON.stringify({ savedAt: now, days: DAYS, bars }));
    done++;
    if (done % 25 === 0) console.log(`fetched ${done}/${sample.length}`);
  }
}
await Promise.all([worker(), worker(), worker()]);
console.log(`done=${done}`);
