import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor, coarsen, isPrecisionError } from '../src/execution/monitor.js';
import { PlanStore } from '../src/commands/planStore.js';
import { Journal } from '../src/journal.js';
import type { AlertBus, AlertInput } from '../src/alerts.js';
import type { KillSwitch } from '../src/execution/killSwitch.js';
import type { AlgoRequest, AlgoRow, PositionRow, PrivateClient } from '../src/exchange/private.js';
import type { TradePlan } from '../src/rules/plan.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');

/** LINKUSDT 2026-12-13 shape: SHORT 7.2050, SL 7.2950, TP1 7.1150. */
const plan = (): TradePlan => ({
  symbol: 'LINKUSDT',
  side: -1,
  bucket: '4-8h',
  ruleset: ['trend4', 'flow3', 'cost'],
  ruleVersion: '2.0.0',
  ruleHash: 'x'.repeat(64),
  assetClass: 'crypto',
  atrPct: 1,
  entry: 7.205,
  sl: 7.295,
  tp1: 7.115,
  tp2: 7.025,
  qty: 134.86,
  stopPct: 1.24,
  feeR: 0.081,
  riskPct: 0.65,
  riskUsdt: 12.07,
  notional: 971.66,
  margin: 194,
  timeStop: NOW + 8 * 3_600_000,
  expiresAt: NOW + 5 * 60_000,
  probe: false,
  tier: 'FULL',
  spreadPct: 0.01,
  horizonHours: 8,
  playbook: 'TREND',
  tp1Ratio: 0.6,
  fundingCostR: 0
});

const position = (): PositionRow => ({
  symbol: 'LINKUSDT',
  positionAmt: '-134.86',
  entryPrice: '7.205',
  markPrice: '7.16',
  unRealizedProfit: '1',
  leverage: '5',
  marginType: 'isolated',
  liquidationPrice: '9.5'
} as PositionRow);

let algoSeq = 1;
const algo = (clientAlgoId: string, orderType: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET', triggerPrice: number): AlgoRow => ({
  algoId: algoSeq++,
  symbol: 'LINKUSDT',
  clientAlgoId,
  orderType,
  triggerPrice: String(triggerPrice),
  quantity: orderType === 'STOP_MARKET' ? '0' : '53',
  algoStatus: 'NEW',
  closePosition: orderType === 'STOP_MARKET'
} as AlgoRow);

const idOf = (planId: string, suffix: string): string => `${planId}-${suffix}`.slice(0, 32);

test('precision errors are recognised and coarsening never tightens the stop', () => {
  assert.equal(isPrecisionError(new Error('Precision is over the maximum defined for this asset.')), true);
  assert.equal(isPrecisionError(new Error('BinanceApiError: -1111 invalid precision')), true);
  assert.equal(isPrecisionError(new Error('SL verify failed')), false);
  // SHORT stop above the market: ceil keeps it wider.
  assert.equal(coarsen(7.1674, 0.01, -1), 7.17);
  // LONG stop below the market: floor keeps it wider.
  assert.equal(coarsen(0.12346, 0.0001, 1), 0.1234);
});

test('a rejected SL price is retried on a coarser grid instead of losing BE', async () => {
  const plans = new PlanStore(false, () => NOW);
  const created = plans.create(plan(), 60 * 60_000, true);
  plans.markLive(created.id, created.plan.entry);
  // TP1 is gone: the exchange filled it, so BE must be armed.
  const algos: AlgoRow[] = [
    algo(idOf(created.id, 'sl'), 'STOP_MARKET', 7.295),
    algo(idOf(created.id, 'tp2'), 'TAKE_PROFIT_MARKET', 7.025)
  ];
  const placed: AlgoRequest[] = [];
  const alerts: AlertInput[] = [];
  const journal = new Journal(null, () => NOW);
  const client = {
    getPositions: async () => [position()],
    getOpenAlgos: async () => algos,
    cancelAlgo: async () => ({}),
    placeAlgoOrder: async (request: AlgoRequest) => {
      // The 3-decimal grid (tick 0.001) is rejected by a 0.01 instrument.
      if (String(request.triggerPrice) === '7.187') {
        throw new Error('Precision is over the maximum defined for this asset.');
      }
      placed.push(request);
      const row = algo(request.clientAlgoId ?? `algo-${algoSeq}`, request.type, request.triggerPrice);
      algos.push(row);
      return row;
    },
    closePosition: async () => ({})
  } as unknown as PrivateClient;
  const monitor = new Monitor({
    client,
    plans,
    alerts: { raise: async (input: AlertInput) => { alerts.push(input); return { ...input, id: 'a', ts: NOW }; } } as unknown as AlertBus,
    killSwitch: { status: () => ({ enabled: false, reason: '' }) } as unknown as KillSwitch,
    journal,
    now: () => NOW,
    price: async () => ({ last: 7.15, closed15m: { closeTime: NOW, close: 7.14 } }),
    tickSize: async () => 0.001
  });

  await monitor.tick();

  assert.ok(placed.length >= 1, 'the retry must place a stop');
  assert.equal(placed[0]!.triggerPrice, 7.19, '0.01 grid, rounded away from the market');
  assert.equal(created.managedSl, 7.19);
  assert.equal(created.beMoved, true);
  assert.ok(alerts.some((alert) => alert.kind === 'SL_PRECISION_RETRY'));
  const moved = await journal.list({ kind: 'sl_moved' });
  assert.equal(moved.length, 1);
  assert.equal(moved[0]!.payload.to, 7.19);
});
