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
const riskPct = 0.005;

// ---------- 1) clean up ----------
const algos = await call('GET', '/fapi/v1/openAlgoOrders', { symbol });
for (const o of (Array.isArray(algos.data) ? algos.data : [])) {
  const c = await call('DELETE', '/fapi/v1/algoOrder', { symbol, algoId: o.algoId });
  console.log('CANCEL_ALGO=' + JSON.stringify({ id: o.algoId, status: c.status }));
}
const openOrd = await call('GET', '/fapi/v1/openOrders', { symbol });
for (const o of (Array.isArray(openOrd.data) ? openOrd.data : [])) {
  const c = await call('DELETE', '/fapi/v1/order', { symbol, orderId: o.orderId });
  console.log('CANCEL_ORDER=' + JSON.stringify({ id: o.orderId, status: c.status }));
}
let pr = await call('GET', '/fapi/v2/positionRisk', { symbol });
let amt0 = Number(pr.data.find((x) => x.symbol === symbol)?.positionAmt || 0);
if (amt0 !== 0) {
  const side = amt0 < 0 ? 'BUY' : 'SELL';
  const c = await call('POST', '/fapi/v1/order', { symbol, side, type: 'MARKET', quantity: Math.abs(amt0), reduceOnly: true, newClientOrderId: 'mc-bnb-flat-' + Date.now() });
  log('FLATTEN', c);
  for (let i = 0; i < 8; i++) {
    await sleep(600);
    pr = await call('GET', '/fapi/v2/positionRisk', { symbol });
    amt0 = Number(pr.data.find((x) => x.symbol === symbol)?.positionAmt || 0);
    if (amt0 === 0) break;
  }
}
console.log('FLAT=' + JSON.stringify({ amt: amt0 }));

// ---------- 2) plan ----------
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
const minNotional = +f('MIN_NOTIONAL').notional;
const dp = (x) => (String(x).split('.')[1] || '').length;
const pdp = dp(tick);
const qdp = dp(step);
const rp = (v) => +v.toFixed(pdp);
const rq = (v) => +v.toFixed(qdp);

const bars15 = k15.map((x) => ({ h: +x[2], l: +x[3], c: +x[4] }));
const atr = (b, p = 14) => { const tr = []; for (let i = 1; i < b.length; i++) tr.push(Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c))); return tr.slice(-p).reduce((a, x) => a + x, 0) / p; };
const a15 = atr(bars15);
const bid = +book.bidPrice;
const ask = +book.askPrice;
const high24 = +t24.highPrice;
const swingHigh = Math.max(...bars15.slice(-6).map((b) => b.h));
const sl = rp(Math.ceil((Math.max(swingHigh, high24) + 0.3 * a15) / tick) * tick);
const entry = rp(Math.floor(bid / tick) * tick); // marketable sell at bid
const dist = sl - entry;

const bal = (await call('GET', '/fapi/v2/balance')).data.find((b) => b.asset === 'USDT');
const equity = Number(bal.balance);
const riskUsdt = equity * riskPct;
const qty = rq(Math.floor((riskUsdt / dist) / step) * step);
const notional = qty * entry;

console.log('PLAN=' + JSON.stringify({ equity, riskUsdt: +riskUsdt.toFixed(2), bid, ask, entry, sl, dist: +dist.toFixed(3), distPct: +(dist / entry * 100).toFixed(2), qty, notional: +notional.toFixed(0), margin5x: +(notional / 5).toFixed(0), feeR: +(0.001 / (dist / entry)).toFixed(3) }));

// ---------- 3) entry ----------
let res = await call('POST', '/fapi/v1/order', {
  symbol, side: 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: qty, price: entry,
  newClientOrderId: 'mc-bnb2-' + Date.now(), newOrderRespType: 'RESULT',
});
log('ENTRY', res);
let filled = Number(res.data?.executedQty || 0);
let orderId = res.data?.orderId;
for (let i = 0; i < 6 && filled < qty; i++) {
  await sleep(1200);
  const st = await call('GET', '/fapi/v1/order', { symbol, orderId });
  if (st.status === 200) filled = Number(st.data.executedQty || 0);
  if (st.status === 200 && ['CANCELED', 'EXPIRED', 'REJECTED'].includes(st.data.status)) break;
}
if (filled < qty) {
  await call('DELETE', '/fapi/v1/order', { symbol, orderId });
  const rest = rq(qty - filled);
  if (rest > 0) {
    const m = await call('POST', '/fapi/v1/order', { symbol, side: 'SELL', type: 'MARKET', quantity: rest, newClientOrderId: 'mc-bnb2-m-' + Date.now() });
    log('ENTRY_MARKET_REST', m);
    filled = qty;
  }
}

const pr2 = await call('GET', '/fapi/v2/positionRisk', { symbol });
const p = pr2.data.find((x) => x.symbol === symbol);
const amt = Math.abs(Number(p?.positionAmt || 0));
const avgEntry = Number(p?.entryPrice || entry);
console.log('POSITION=' + JSON.stringify({ amt: p?.positionAmt, entry: p?.entryPrice, mark: p?.markPrice, lev: p?.leverage, mt: p?.marginType }));
if (!amt) { console.log('RESULT=NO_POSITION'); process.exit(0); }

// ---------- 4) protection ----------
const d = sl - avgEntry;
const tp1 = rp(avgEntry - d);
const tp2 = rp(avgEntry - 2 * d);
const h1 = rq(Math.floor((amt * 0.4) / step) * step);
const h2 = rq(amt - h1);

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
const slRes = await algo('SL', { type: 'STOP_MARKET', triggerPrice: sl, closePosition: true, clientAlgoId: 'mc-bnb2-sl-' + Date.now() });
if (slRes.status !== 200) {
  const c = await call('POST', '/fapi/v1/order', { symbol, side: 'BUY', type: 'MARKET', quantity: amt, reduceOnly: true, newClientOrderId: 'mc-bnb2-fail-' + Date.now() });
  log('FAILSAFE_CLOSE', c);
  process.exit(0);
}
const t1 = await algo('TP1', { type: 'TAKE_PROFIT_MARKET', triggerPrice: tp1, quantity: h1, clientAlgoId: 'mc-bnb2-tp1-' + Date.now() });
const t2 = await algo('TP2', { type: 'TAKE_PROFIT_MARKET', triggerPrice: tp2, quantity: h2, clientAlgoId: 'mc-bnb2-tp2-' + Date.now() });
console.log('RESULT=' + JSON.stringify({ amt, entry: avgEntry, sl, tp1, tp2, h1, h2, riskUsdt: +(amt * d).toFixed(2), ok: [slRes.status, t1.status, t2.status].every((s) => s === 200) }));
fs.writeFileSync('research/backtest/out/last-order.json', JSON.stringify({ at: new Date().toISOString(), plan: { equity, riskUsdt, entry, sl, qty }, position: p, algos: [slRes.data, t1.data, t2.data] }, null, 2));
