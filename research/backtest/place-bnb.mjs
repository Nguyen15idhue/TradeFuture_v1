import crypto from 'node:crypto';
import fs from 'node:fs';
process.loadEnvFile('.env');

const base = (process.env.BINANCE_DEMO_BASE_URL || 'https://demo-fapi.binance.com').replace(/\/+$/, '');
const key = process.env.BINANCE_API_KEY;
const secret = process.env.BINANCE_API_SECRET;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const q = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  p.set('timestamp', String(Date.now()));
  p.set('recvWindow', '5000');
  const raw = p.toString();
  return raw + '&signature=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
};
const call = async (method, path, params = {}) => {
  const res = await fetch(base + path + '?' + q(params), { method, headers: { 'X-MBX-APIKEY': key }, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const pub = async (path) => (await fetch(base + path, { signal: AbortSignal.timeout(15000) })).json();
const log = (l, r) => console.log(l + '=' + JSON.stringify({ status: r.status, data: r.data }));

const symbol = 'BNBUSDT';
const riskPct = 0.005; // 0.5% — trader-style small risk per position
const maxRiskUsdt = Number(process.env.RISK_USDT || 0);

// 1) market context
const [book, t24, ex, k15, k1] = await Promise.all([
  pub(`/fapi/v1/ticker/bookTicker?symbol=${symbol}`),
  pub(`/fapi/v1/ticker/24hr?symbol=${symbol}`),
  pub('/fapi/v1/exchangeInfo'),
  pub(`/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=40`),
  pub(`/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=60`),
]);
const sym = ex.symbols.find((s) => s.symbol === symbol);
const f = (t) => sym.filters.find((x) => x.filterType === t);
const tick = +f('PRICE_FILTER').tickSize;
const step = +f('LOT_SIZE').stepSize;
const minQty = +f('LOT_SIZE').minQty;
const minNotional = +f('MIN_NOTIONAL').notional;
const dp = (x) => (String(x).split('.')[1] || '').length;
const pdp = dp(tick);
const qdp = dp(step);
const rp = (v) => +v.toFixed(pdp);
const rq = (v) => +v.toFixed(qdp);

const bars15 = k15.map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4] }));
const bars1 = k1.map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4] }));
const atr = (b, p = 14) => { const tr = []; for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c))); return tr.slice(-p).reduce((a, x) => a + x, 0) / p; };
const a15 = atr(bars15);
const a1 = atr(bars1);

const ask = +book.askPrice;
const bid = +book.bidPrice;
const last = +t24.lastPrice;
const high24 = +t24.highPrice;

// 2) plan: SHORT at the ask (maker), invalidation above both the 6-bar swing
//    and the 24h high, TP1 = 1R (40%), TP2 = 2R (60%).
const swingHigh = Math.max(...bars15.slice(-6).map((b) => b.h));
const entryRaw = ask;
const slRaw = Math.max(swingHigh, high24) + 0.3 * a15;
const entry = rp(Math.floor(entryRaw / tick) * tick);
const sl = rp(Math.ceil(slRaw / tick) * tick);
const dist = sl - entry;
const distPct = dist / entry;

const bal = (await call('GET', '/fapi/v2/balance')).data.find((b) => b.asset === 'USDT');
const equity = Number(bal.balance);
const riskUsdt = maxRiskUsdt > 0 ? maxRiskUsdt : equity * riskPct;
let qty = Math.floor((riskUsdt / dist) / step) * step;
qty = rq(qty);
const notional = qty * entry;
const tp1 = rp(entry - dist);
const tp2 = rp(entry - 2 * dist);
const feeR = (0.0002 * 2 + 0.0005) / distPct;

const plan = {
  symbol, side: 'SHORT', equity, riskPct, riskUsdt: +riskUsdt.toFixed(2),
  book: { bid, ask }, last, high24, swingHigh, atr15: +a15.toFixed(4), atr1hPct: +(a1 / last * 100).toFixed(2),
  entry, sl, dist: +dist.toFixed(4), distPct: +(distPct * 100).toFixed(2),
  tp1, tp2, qty, notional: +notional.toFixed(0), margin5x: +(notional / 5).toFixed(0), feeR: +feeR.toFixed(3),
  minQty, minNotional, tick, step,
};
console.log('PLAN=' + JSON.stringify(plan, null, 1));

if (qty < minQty || notional < minNotional) { console.log('ABORT=size_below_filter'); process.exit(0); }
if (feeR > 0.12) { console.log('ABORT=fee_gate'); process.exit(0); }

// 3) leverage / margin
log('LEVERAGE', await call('POST', '/fapi/v1/leverage', { symbol, leverage: 5 }));
log('MARGIN', await call('POST', '/fapi/v1/marginType', { symbol, marginType: 'ISOLATED' }));

// 4) entry: maker limit at ask; if not filled in ~12s, cross the spread once.
const cid = 'mc-bnb-' + Date.now();
let entryOrder = await call('POST', '/fapi/v1/order', {
  symbol, side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: qty, price: entry,
  newClientOrderId: cid, newOrderRespType: 'RESULT',
});
log('ENTRY_LIMIT', entryOrder);
let filled = Number(entryOrder.data?.executedQty || 0);
let orderId = entryOrder.data?.orderId;

for (let i = 0; i < 6 && filled === 0; i++) {
  await sleep(2000);
  const st = await call('GET', '/fapi/v1/order', { symbol, orderId });
  if (st.status === 200) filled = Number(st.data.executedQty || 0);
  if (filled > 0) break;
  if (st.status === 200 && ['CANCELED', 'EXPIRED', 'REJECTED'].includes(st.data.status)) break;
}
if (filled === 0) {
  console.log('MAKER_NOT_FILLED=cross_spread');
  const c = await call('DELETE', '/fapi/v1/order', { symbol, orderId });
  log('CANCEL_MAKER', c);
  const px = rp(Math.floor(bid / tick) * tick);
  entryOrder = await call('POST', '/fapi/v1/order', {
    symbol, side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: qty, price: px,
    newClientOrderId: cid + '-x', newOrderRespType: 'RESULT',
  });
  log('ENTRY_CROSS', entryOrder);
  orderId = entryOrder.data?.orderId;
  filled = Number(entryOrder.data?.executedQty || 0);
  for (let i = 0; i < 6 && filled === 0; i++) {
    await sleep(1500);
    const st = await call('GET', '/fapi/v1/order', { symbol, orderId });
    if (st.status === 200) filled = Number(st.data.executedQty || 0);
  }
}
if (filled < qty) {
  const c = await call('DELETE', '/fapi/v1/order', { symbol, orderId });
  console.log('CANCEL_REMAINDER=' + JSON.stringify({ status: c.status, filled }));
}
if (!filled) { console.log('RESULT=NOT_FILLED'); process.exit(0); }

const pos = await call('GET', '/fapi/v2/positionRisk', { symbol });
const p = pos.data.find((x) => x.symbol === symbol);
const amt = Math.abs(Number(p?.positionAmt || filled));
console.log('POSITION=' + JSON.stringify({ amt: p?.positionAmt, entry: p?.entryPrice, mark: p?.markPrice, lev: p?.leverage, mt: p?.marginType }));

// 5) protection
async function algo(label, params) {
  const r = await call('POST', '/fapi/v1/algoOrder', {
    algoType: 'CONDITIONAL', symbol, side: 'BUY', positionSide: 'BOTH',
    type: params.type, triggerPrice: params.triggerPrice,
    workingType: 'MARK_PRICE', priceProtect: 'true', clientAlgoId: params.clientAlgoId,
    ...(params.closePosition ? { closePosition: 'true' } : {}),
    ...(params.quantity ? { quantity: params.quantity, reduceOnly: 'true' } : {}),
  });
  log(label, r);
  return r;
}
const slRes = await algo('SL', { type: 'STOP_MARKET', triggerPrice: sl, closePosition: true, clientAlgoId: 'mc-bnb-sl-' + Date.now() });
if (slRes.status !== 200) {
  const close = await call('POST', '/fapi/v1/order', { symbol, side: 'BUY', type: 'MARKET', quantity: amt, reduceOnly: true, newClientOrderId: 'mc-bnb-fail-' + Date.now() });
  log('FAILSAFE_CLOSE', close);
  process.exit(0);
}
const h1 = rq(Math.floor((amt * 0.4) / step) * step);
const h2 = rq(amt - h1);
const t1 = await algo('TP1', { type: 'TAKE_PROFIT_MARKET', triggerPrice: tp1, quantity: h1, clientAlgoId: 'mc-bnb-tp1-' + Date.now() });
const t2 = await algo('TP2', { type: 'TAKE_PROFIT_MARKET', triggerPrice: tp2, quantity: h2, clientAlgoId: 'mc-bnb-tp2-' + Date.now() });
console.log('RESULT=' + JSON.stringify({ amt, entry: p?.entryPrice, sl: slRes.status === 200, tp1: t1.status === 200, tp2: t2.status === 200, h1, h2 }));
fs.writeFileSync('research/backtest/out/last-order.json', JSON.stringify({ at: new Date().toISOString(), plan, position: p, sl: slRes.data, tp1: t1.data, tp2: t2.data }, null, 2));
