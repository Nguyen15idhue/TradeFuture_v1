import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, validPlan, NOW } from './helpers/pack.js';
import { answerFromPack, resolveSymbol } from '../src/commands/ask.js';
import { UniverseScanner } from '../src/commands/scan.js';
import { CommandService } from '../src/commands/service.js';
import { PlanStore } from '../src/commands/planStore.js';
import { createPrivateClient, signQuery } from '../src/exchange/private.js';
import type { BinanceClient } from '../src/binance.js';
import type { UniverseEntry } from '../src/universe.js';
import type { FactPackService } from '../src/factpack.js';
import type { UniverseScanner as ScannerType } from '../src/commands/scan.js';
import type { UniverseService } from '../src/universe.js';

const entry = (symbol: string): UniverseEntry => ({
  symbol,
  contractType: 'PERPETUAL',
  status: 'TRADING',
  baseAsset: symbol.replace('USDT', ''),
  quoteAsset: 'USDT',
  onboardDate: NOW - 200 * 86_400_000,
  filters: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0, maxPrice: 1e9, minNotional: 5 },
  filtersHash: 'h',
  maxLeverage: null,
  qv24h: 100_000_000,
  lastPrice: 100,
  changePct: 1
});

const klineRows = (start: number): Array<Array<string | number>> =>
  Array.from({ length: 120 }, (_, i) => {
    const price = 100 + i * 0.2;
    return [start + i * 3_600_000, String(price), String(price + 1), String(price - 1), String(price + 0.5), '10', start + i * 3_600_000 + 3_599_999, '1000', 1, '5', '600', '0'];
  });

test('ask answers only fact-pack questions', () => {
  const pack = basePack();
  let inScope = 0;
  for (let i = 0; i < 20; i++) {
    const answer = answerFromPack(pack, `BTCUSDT giá bao nhiêu lần ${i + 1}`);
    if (answer.ok) inScope += 1;
  }
  let outScope = 0;
  for (let i = 0; i < 20; i++) {
    const answer = answerFromPack(pack, `thời tiết hôm nay ${i + 1}`);
    if (!answer.ok && answer.code === 'OUT_OF_SCOPE') outScope += 1;
  }
  assert.equal(inScope, 20);
  assert.equal(outScope, 20);
  assert.equal(resolveSymbol('ethusdt thế nào'), 'ETHUSDT');
});

test('scanner returns gate rows for liquid symbols', async () => {
  const client = {
    getKlines: async (_symbol: string) => klineRows(NOW - 120 * 3_600_000)
  } as unknown as BinanceClient;
  const scanner = new UniverseScanner(client, () => NOW);
  const rows = await scanner.scan([entry('BTCUSDT'), entry('ETHUSDT')], { limit: 2, concurrency: 2 });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.side === 'LONG' || row.side === 'NONE'));
  assert.ok(rows.every((row) => row.pass >= 0 && row.pass <= 7));
});

test('command service creates a plan and enters paper idempotently', async () => {
  const pack = basePack();
  const factPack = { build: async () => pack } as unknown as FactPackService;
  const universe = { get: async () => ({ entries: [], counts: { crypto: 0, tradfi: 0, total: 0 } }) } as unknown as UniverseService;
  const scanner = { scan: async () => [] } as unknown as ScannerType;
  const plans = new PlanStore(false, () => NOW);
  const service = new CommandService({ universe, factPack, plans, scanner, privateClient: null, equity: 4855 });

  const planResult = await service.execute('/plan BTCUSDT 8 long');
  assert.equal(planResult.ok, true);
  const planId = (planResult.data as { planId: string }).planId;
  assert.ok(planId.startsWith('pln_'));

  const first = await service.execute(`/enter ${planId}`);
  assert.equal(first.ok, true);
  assert.ok(first.reply.includes('PAPER_ENTERED'));
  const second = await service.execute(`/enter ${planId}`);
  assert.ok(second.reply.includes('đã enter trước đó'));

  const status = await service.execute('/status');
  assert.equal(status.code, 'EXCHANGE_UNAVAILABLE');
  const risk = await service.execute('/risk');
  assert.equal(risk.ok, true);
});

test('free text never becomes a command', async () => {
  const service = new CommandService({
    universe: {} as unknown as UniverseService,
    factPack: {} as unknown as FactPackService,
    plans: new PlanStore(false, () => NOW),
    scanner: {} as unknown as ScannerType,
    privateClient: null
  });
  const result = await service.execute('mua BTC ngay');
  assert.equal(result.code, 'FREE_TEXT');
});

const makeService = (overrides: {
  aiReview?: Parameters<typeof CommandService.prototype.constructor>[0]['aiReview'];
  paper?: boolean;
  plans?: PlanStore;
  withPresence?: boolean;
  symbol?: string;
  executor?: ConstructorParameters<typeof CommandService>[0]['executor'];
  execPrice?: ConstructorParameters<typeof CommandService>[0]['execPrice'];
} = {}) => {
  const pack = basePack((p) => { if (overrides.symbol) p.symbol = overrides.symbol; });
  const factPack = { build: async () => pack } as unknown as FactPackService;
  const snapshot = { entries: [entry('BTCUSDT')], counts: { crypto: 1, tradfi: 0, total: 1 }, at: NOW };
  const universe = {
    get: async () => snapshot,
    ...(overrides.withPresence ? { getBoth: async () => ({ data: snapshot, exec: snapshot }) } : {})
  } as unknown as UniverseService;
  const scanner = { scan: async () => [] } as unknown as ScannerType;
  const plans = overrides.plans ?? new PlanStore(false, () => NOW);
  return new CommandService({
    universe, factPack, plans, scanner, privateClient: null,
    equity: 4855, paper: overrides.paper, aiReview: overrides.aiReview,
    executor: overrides.executor, execPrice: overrides.execPrice
  });
};

test('env guard blocks a plan for a symbol missing from the exec universe', async () => {
  const service = makeService({ withPresence: true, symbol: 'BZUSDT' });
  const result = await service.execute('/plan BZUSDT 8 long');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_TRADE');
  assert.ok(JSON.stringify(result.data).includes('SYMBOL_NOT_TRADEABLE'));
});

test('AI VETO prevents plan creation; AI ENTER approves it', async () => {
  const vetoed = makeService({ aiReview: async () => ({ decision: { verdict: 'VETO', reasons: ['critic'], requiresConfirm: false } }) });
  const blocked = await vetoed.execute('/plan BTCUSDT 8 long');
  assert.equal(blocked.code, 'AI_NOT_APPROVED');

  const approved = makeService({ aiReview: async () => ({ decision: { verdict: 'ENTER', reasons: ['ok'], requiresConfirm: true } }) });
  const created = await approved.execute('/plan BTCUSDT 8 long');
  assert.equal(created.ok, true);
  assert.equal((created.data as { aiVerdict?: string }).aiVerdict, 'ENTER');
  const entered = await approved.execute(`/enter ${(created.data as { planId: string }).planId}`);
  assert.ok(entered.reply.includes('PAPER_ENTERED'));
});

test('enter rejects when risk budget is exhausted and does not mutate on live mode', async () => {
  const plans = new PlanStore(false, () => NOW);
  const service = makeService({ plans });
  for (let i = 0; i < 3; i++) {
    const created = await service.execute('/plan BTCUSDT 8 long');
    const id = (created.data as { planId: string }).planId;
    assert.equal((await service.execute(`/enter ${id}`)).ok, true);
  }
  const extra = await service.execute('/plan BTCUSDT 8 long');
  const extraId = (extra.data as { planId: string }).planId;
  assert.equal((await service.execute(`/enter ${extraId}`)).code, 'RISK_BUDGET');

  const livePlans = new PlanStore(false, () => NOW);
  const live = makeService({ plans: livePlans, paper: false });
  const livePlan = await live.execute('/plan BTCUSDT 8 long');
  const liveId = (livePlan.data as { planId: string }).planId;
  assert.equal((await live.execute(`/enter ${liveId}`)).code, 'LIVE_EXECUTION_NOT_READY');
  assert.equal(livePlans.get(liveId)?.status, 'NEW');
});

test('live enter uses exec-env price at order time, not the data-env price', async () => {
  let seen = 0;
  const executor = {
    execute: async (input: { marketPrice: number }) => {
      seen = input.marketPrice;
      return { ok: true, filledQty: 1, avgPrice: input.marketPrice, slippagePct: 0, algos: 3, reasons: [] };
    }
  } as unknown as ConstructorParameters<typeof CommandService>[0]['executor'];
  const service = makeService({ paper: false, executor, execPrice: async () => 123.45 });
  const created = await service.execute('/plan BTCUSDT 8 long');
  const id = (created.data as { planId: string }).planId;
  const result = await service.execute(`/enter ${id}`);
  assert.equal(result.ok, true);
  assert.equal(seen, 123.45);
});

test('order writes are never retried by the private client', async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls++; return new Response('{"msg":"down"}', { status: 500 }); }) as unknown as typeof fetch;
  const client = createPrivateClient({ baseUrl: 'https://example.test', apiKey: 'k', apiSecret: 's', fetchImpl });
  await assert.rejects(() => client.closePosition('BTCUSDT', 1));
  assert.equal(calls, 1);
});

test('signed GET retries with a fresh timestamp after -1021', async () => {
  const urls: string[] = [];
  let now = 1_000;
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    if (urls.length === 1) {
      return new Response('{"code":-1021,"msg":"Timestamp for this request is outside of the recvWindow."}', { status: 400 });
    }
    return new Response('[]', { status: 200 });
  }) as unknown as typeof fetch;
  const client = createPrivateClient({
    baseUrl: 'https://example.test',
    apiKey: 'k',
    apiSecret: 's',
    fetchImpl,
    now: () => { now += 1_000; return now; }
  });

  const positions = await client.getPositions();
  assert.deepEqual(positions, []);
  assert.equal(urls.length, 2);
  assert.notEqual(urls[0], urls[1], 'retry must be re-signed with a new timestamp');
});

test('closeSymbol closes the position before cancelling algos', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    if (url.includes('positionRisk')) {
      calls.push('positions');
      return new Response(JSON.stringify([{ symbol: 'BTCUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100', unRealizedProfit: '0', leverage: '5', marginType: 'isolated', liquidationPrice: '0' }]), { status: 200 });
    }
    if (url.includes('openAlgoOrders')) {
      calls.push('algos');
      return new Response(JSON.stringify([{ algoId: 1, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '99', quantity: '1', algoStatus: 'NEW' }]), { status: 200 });
    }
    calls.push(url.includes('algoOrder') ? 'cancel' : 'close');
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const client = createPrivateClient({ baseUrl: 'https://example.test', apiKey: 'k', apiSecret: 's', fetchImpl });
  const result = await client.closeSymbol('BTCUSDT');
  assert.equal(result.closed, true);
  assert.equal(result.cancelledAlgos, 1);
  assert.equal(calls.indexOf('close') < calls.indexOf('cancel'), true);
});

test('signQuery is deterministic and signed', () => {
  const first = signQuery('secret', { symbol: 'BTCUSDT' }, 123);
  const second = signQuery('secret', { symbol: 'BTCUSDT' }, 123);
  assert.equal(first, second);
  assert.ok(first.includes('timestamp=123'));
  assert.match(first, /signature=[0-9a-f]{64}$/);
  assert.notEqual(first, signQuery('other', { symbol: 'BTCUSDT' }, 123));
});
