import test from 'node:test';
import assert from 'node:assert/strict';
import { AskService } from '../src/chat/askService.js';
import { basePack } from './helpers/pack.js';
import { PlanStore } from '../src/commands/planStore.js';
import { sessionAt } from '../src/sessions.js';
import type { UniverseEntry, UniverseService } from '../src/universe.js';
import type { FactPackService } from '../src/factpack.js';
import type { UniverseScanner, ScanRow } from '../src/commands/scan.js';

const NOW = Date.parse('2026-12-09T15:00:00Z');

const entry: UniverseEntry = {
  symbol: 'BTCUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT',
  onboardDate: NOW - 100 * 86_400_000,
  filters: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0, maxPrice: 1e6, minNotional: 5 },
  filtersHash: 'x', maxLeverage: 20, qv24h: 100_000_000, lastPrice: 100, changePct: 1
};

const row = (overrides: Partial<ScanRow> = {}): ScanRow => ({
  symbol: 'BTCUSDT', side: 'LONG', pass: 6, fails: ['flow3'], hours: 12,
  gates: ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr'],
  trend4: 1, trend1: 1, flow3: 0.4, stopPct: 1.29, atrPct: 1, price: 100,
  class: 'crypto', feeR: 0.077, qv24h: 100_000_000, changePct: 1,
  ...overrides
});

const makeAsk = (options: { ai?: boolean; rows?: ScanRow[]; tradfiClosed?: boolean } = {}) => {
  const packFor = (symbol: string) => {
    const pack = basePack((p) => {
      p.symbol = symbol;
      p.flow.taker3 = 0.4;
      if (options.tradfiClosed) {
        p.class = 'tradfi';
        p.context.session = sessionAt(Date.parse('2026-12-12T15:00:00Z'));
      }
    });
    return pack;
  };
  return new AskService({
    universe: {
      get: async () => ({
        env: 'demo', at: NOW,
        entries: [entry, { ...entry, symbol: 'BNBUSDT', baseAsset: 'BNB' }],
        counts: { crypto: 2, tradfi: 0, total: 2 }, universeHash: 'x'
      })
    } as unknown as UniverseService,
    factPack: { build: async (symbol: string) => packFor(symbol) } as unknown as FactPackService,
    plans: new PlanStore(false, () => NOW),
    scanner: { scan: async () => options.rows ?? [row()] } as unknown as UniverseScanner,
    aiReview: options.ai === false ? undefined : async (pack, planResult) => ({
      decision: { verdict: 'ENTER', reasons: ['ok'], requiresConfirm: true },
      analyst: {
        symbol: pack.symbol,
        horizon: planResult.plan!.bucket,
        side: planResult.plan!.side === 1 ? 'LONG' : 'SHORT',
        thesis: 'EMA20 4h 95 và flow chưa thuận',
        whyNow: 'giá 100 trên EMA',
        whyNotWait: 'chờ sẽ mất R:R',
        risks: ['range hẹp', 'BTC đảo chiều', 'funding sát'],
        invalidation: '1h close dưới 98',
        confidence: 75,
        citations: ['price.last', 'context.market.btcChg1h', 'context.newsStatus']
      }
    }),
    equity: 4855
  });
};

test('B-03: scout ranks a PROBE candidate without creating a planId', async () => {
  const ask = makeAsk();
  const result = await ask.scout(['--hours=12', '--top=1']);
  assert.equal(result.ok, true);
  const data = result.data as { items: Array<{ tier: string; softFails: Array<{ id: string }>; confidence: number; citations: string[] }> };
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0]?.tier, 'PROBE');
  assert.equal(data.items[0]?.softFails[0]?.id, 'flow3');
  assert.ok(data.items[0]!.confidence >= 70);
  assert.ok(data.items[0]!.citations.includes('context.market.btcChg1h'));
  assert.equal(JSON.stringify(result.data).includes('planId'), false);
});

test('B-03: scout returns AI_UNAVAILABLE when no provider is configured', async () => {
  const ask = makeAsk({ ai: false });
  const result = await ask.scout(['--hours=12']);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'AI_UNAVAILABLE');
});

test('G-05: data intent "lệnh tốt nhất 12h" uses scout', async () => {
  const ask = makeAsk();
  const result = await ask.data('quét all symbol cho lệnh tốt nhất giữ 12h');
  assert.equal(result.ok, true);
  const data = result.data as { items: unknown[] };
  assert.ok(data.items.length >= 1);
});

test('G-05: data intent for a symbol returns tier + observation + citations', async () => {
  const ask = makeAsk();
  const result = await ask.data('BNB có đủ tốt để vào không, 12h');
  assert.equal(result.ok, true);
  const data = result.data as { symbol: string; tier: string; observation: unknown; citations: string[] };
  assert.equal(data.symbol, 'BNBUSDT');
  assert.ok(data.observation);
  assert.ok(data.citations.includes('context.newsStatus'));
});

test('B-03: tradfi outside session returns empty with a reason', async () => {
  const ask = makeAsk({ rows: [row({ class: 'tradfi' })], tradfiClosed: true });
  const result = await ask.scout(['--hours=12', '--class=tradfi']);
  assert.equal(result.ok, true);
  assert.ok(result.reply.includes('ngoài phiên'));
  const data = result.data as { items: unknown[] };
  assert.equal(data.items.length, 0);
});
