import test from 'node:test';
import assert from 'node:assert/strict';
import { basePack, validPlan, NOW } from './helpers/pack.js';
import type { TradePlan } from '../src/rules/plan.js';
import type { PrivateClient, OrderRequest, AlgoRequest, OrderRow, AlgoRow } from '../src/exchange/private.js';
import type { Pool } from 'mysql2/promise';
import { computeRisk } from '../src/rules/risk.js';
import { reachFor } from '../src/rules/config.js';
import { KillSwitch } from '../src/execution/killSwitch.js';
import { ExecutionService } from '../src/execution/executor.js';
import { AlertBus } from '../src/alerts.js';
import { parseCommand } from '../src/commands/parser.js';
import { UniverseScanner } from '../src/commands/scan.js';
import type { UniverseEntry } from '../src/universe.js';

const filters = { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 };
const fakeDb = { execute: async () => [[]] } as unknown as Pool;
const plan = (): TradePlan => validPlan(basePack()).plan!;

test('risk is dynamic and clamped, never a fixed 1%', () => {
  const small = computeRisk({ stopPct: 0.1, atr1hPct: 1, corePass: 4, equity: 10_000 });
  const wide = computeRisk({ stopPct: 5, atr1hPct: 3, corePass: 8, equity: 10_000 });
  assert.ok(small.riskPct >= 0.15 && small.riskPct <= 1);
  assert.ok(wide.riskPct >= 0.15 && wide.riskPct <= 1);
  assert.notEqual(small.riskPct, 1);
  assert.ok(wide.riskPct > small.riskPct, 'stop rộng phải cho risk lớn hơn stop hẹp');
  assert.ok(Math.abs(small.riskUsdt - (small.riskPct / 100) * 10_000) < 1e-9);
});

test('risk blocks on max positions and full portfolio budget', () => {
  const tooMany = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 8, equity: 10_000, openPositions: 4 });
  assert.equal(tooMany.blocked, true);
  assert.equal(tooMany.riskPct, 0);
  const full = computeRisk({ stopPct: 1, atr1hPct: 1, corePass: 8, equity: 10_000, portfolioRiskPct: 3 });
  assert.equal(full.blocked, true);
  assert.equal(full.riskPct, 0);
});

test('reach limits follow P75/P90 for each class and horizon', () => {
  const crypto = reachFor('crypto', '4-8h');
  const tradfi = reachFor('tradfi', '8-24h');
  assert.ok(Math.abs(crypto.tp1Max - crypto.p75 * 0.7) < 0.02);
  assert.equal(crypto.tp2Max, crypto.p90);
  assert.ok(tradfi.tp1Max > 0 && tradfi.tp2Max > 0);
});

test('kill switch needs two-step confirm and keeps its reason', () => {
  const kill = new KillSwitch();
  assert.equal(kill.enable(false, 'test').code, 'CONFIRM_REQUIRED');
  assert.equal(kill.status().enabled, false);
  assert.equal(kill.enable(true, 'incident').ok, true);
  assert.equal(kill.status().enabled, true);
  assert.equal(kill.status().reason, 'incident');
  assert.equal(kill.disable(false).code, 'CONFIRM_REQUIRED');
  assert.equal(kill.disable(true).ok, true);
  assert.equal(kill.status().enabled, false);
});

test('parser accepts scan flags but rejects free-form commands', () => {
  const scan = parseCommand('/allsymbol --limit=200 --rows=200 --refresh');
  assert.equal(scan.kind, 'command');
  if (scan.kind === 'command') assert.equal(scan.name, 'allsymbol');
  const tooMany = parseCommand('/allsymbol a b c d e');
  assert.equal(tooMany.kind, 'invalid');
  assert.equal(parseCommand('mua BTCUSDT').kind, 'free_text');
});

class GatedClient implements PrivateClient {
  placed = 0;
  release!: () => void;
  gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  async getBalance() { return []; }
  async getPositions() { return []; }
  async getOpenAlgos() {
    return [
      { algoId: 1, symbol: 'BTCUSDT', orderType: 'STOP_MARKET', triggerPrice: '100', quantity: '1', algoStatus: 'NEW', clientAlgoId: 'pln_dup-sl' },
      { algoId: 2, symbol: 'BTCUSDT', orderType: 'TAKE_PROFIT_MARKET', triggerPrice: '100', quantity: '1', algoStatus: 'NEW', clientAlgoId: 'pln_dup-tp1' },
      { algoId: 3, symbol: 'BTCUSDT', orderType: 'TAKE_PROFIT_MARKET', triggerPrice: '100', quantity: '1', algoStatus: 'NEW', clientAlgoId: 'pln_dup-tp2' }
    ] satisfies AlgoRow[];
  }
  async getOpenOrders() { return []; }
  async getOrder(_symbol: string, orderId: number): Promise<OrderRow> {
    return { orderId, symbol: 'BTCUSDT', status: 'FILLED', executedQty: '1', avgPrice: '100', origQty: '1', side: 'BUY', type: 'LIMIT' };
  }
  async setLeverage() { return {}; }
  async setMarginType() { return {}; }
  async placeOrder(request: OrderRequest): Promise<OrderRow> {
    this.placed += 1;
    await this.gate;
    return { orderId: this.placed, symbol: request.symbol, status: 'FILLED', executedQty: String(request.quantity), avgPrice: String(request.price ?? 100), origQty: String(request.quantity), side: request.side, type: request.type };
  }
  async placeAlgoOrder(request: AlgoRequest): Promise<AlgoRow> {
    return { algoId: 1, symbol: request.symbol, orderType: request.type, triggerPrice: String(request.triggerPrice), quantity: String(request.quantity ?? 0), algoStatus: 'NEW', clientAlgoId: request.clientAlgoId };
  }
  async cancelAlgo() { return {}; }
  async cancelOrder() { return {}; }
  async closePosition() { return {}; }
  async closeSymbol() { return { closed: true, cancelledAlgos: 0, remainingAlgos: 0 }; }
}

test('scanner sees 4h trend, not NONE for every symbol', async () => {
  const base = Date.UTC(2026, 10, 1);
  const now = base + 320 * 3_600_000 + 1_000;
  const fake = {
    async getKlines(_symbol: string, _interval: string, params: { limit?: number } = {}) {
      const limit = params.limit ?? 240;
      return Array.from({ length: limit }, (_, index) => {
        const close = 100 + index * 0.5;
        const open = close - 0.5;
        const t = base + index * 3_600_000;
        return [t, String(open), String(close + 0.2), String(open - 0.2), String(close), '1000', t + 3_599_999, '1000', 10, '650', '650', '0'];
      });
    }
  };
  const entry: UniverseEntry = {
    symbol: 'TESTUSDT',
    contractType: 'PERPETUAL',
    status: 'TRADING',
    baseAsset: 'TEST',
    quoteAsset: 'USDT',
    onboardDate: base - 90 * 86_400_000,
    filters: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, maxQty: 1000, minPrice: 0, maxPrice: 1e6, minNotional: 5 },
    filtersHash: 'x',
    maxLeverage: 20,
    qv24h: 50_000_000,
    lastPrice: 200,
    changePct: 2
  };
  const scanner = new UniverseScanner(fake as never, () => now);
  const rows = await scanner.scan([entry], { limit: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.side, 'LONG');
  assert.equal(rows[0]!.trend1, 1);
  assert.equal(rows[0]!.trend4, 1, 'EMA50(4h) phải có giá trị với 240 nến 1h');
  assert.ok(rows[0]!.pass > 0);
  assert.ok(rows[0]!.stopPct !== null);

  const rows12 = await scanner.scan([entry], { limit: 1, hours: 12 });
  const rows24 = await scanner.scan([entry], { limit: 1, hours: 24 });
  assert.equal(rows12[0]!.hours, 12);
  assert.equal(rows24[0]!.hours, 24);
  assert.deepEqual(rows12[0]!.gates, ['data', 'trend4', 'flow3', 'cost', 'reach', 'rr', 'corr']);
});

test('executor rejects a duplicate in-flight planId before placing twice', async () => {
  const client = new GatedClient();
  const service = new ExecutionService({ client, alerts: new AlertBus(() => NOW, 5000, fakeDb), pollMs: 1, maxWaitMs: 5, sleep: async () => {} });
  const first = service.execute({ plan: plan(), planId: 'pln_dup', filters, marketPrice: 100 });
  const second = await service.execute({ plan: plan(), planId: 'pln_dup', filters, marketPrice: 100 });
  assert.equal(second.code, 'DUPLICATE_ENTRY');
  client.release();
  const result = await first;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(client.placed, 1);
});
