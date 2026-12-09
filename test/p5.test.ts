import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, validPlan, NOW } from './helpers/pack.js';
import { answerFromPack, resolveSymbol } from '../src/commands/ask.js';
import { UniverseScanner } from '../src/commands/scan.js';
import { CommandService } from '../src/commands/service.js';
import { PlanStore } from '../src/commands/planStore.js';
import { signQuery } from '../src/exchange/private.js';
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

test('signQuery is deterministic and signed', () => {
  const first = signQuery('secret', { symbol: 'BTCUSDT' }, 123);
  const second = signQuery('secret', { symbol: 'BTCUSDT' }, 123);
  assert.equal(first, second);
  assert.ok(first.includes('timestamp=123'));
  assert.match(first, /signature=[0-9a-f]{64}$/);
  assert.notEqual(first, signQuery('other', { symbol: 'BTCUSDT' }, 123));
});
