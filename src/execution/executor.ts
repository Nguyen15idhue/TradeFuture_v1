import type { PrivateClient, OrderRow } from '../exchange/private.js';
import type { TradePlan } from '../rules/plan.js';
import type { AlertBus } from '../alerts.js';
import { splitQty, validatePlanOrder, roundPrice, type ContractFilters } from './filters.js';
import { SLIPPAGE_LIMIT_PCT, slippagePct } from './slippage.js';
import type { Journal } from '../journal.js';

export interface ExecutionInput {
  plan: TradePlan;
  planId: string;
  filters: ContractFilters;
  marketPrice: number;
}

export interface ExecutionResult {
  ok: boolean;
  code?: string;
  orderId?: number;
  filledQty: number;
  avgPrice: number;
  slippagePct: number;
  algos: number;
  reasons: string[];
}

export interface ExecutionDeps {
  client: PrivateClient;
  alerts: AlertBus;
  now?: () => number;
  pollMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  journal?: Journal;
  /** Local/relaxed mode: enter with MARKET instead of maker limit + polling. */
  marketEntry?: boolean;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class ExecutionService {
  private readonly inFlight = new Set<string>();
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly maxWaitMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly marketEntry: boolean;

  constructor(private readonly deps: ExecutionDeps) {
    this.now = deps.now ?? Date.now;
    this.pollMs = deps.pollMs ?? 700;
    this.maxWaitMs = deps.maxWaitMs ?? 12_000;
    this.sleep = deps.sleep ?? defaultSleep;
    this.marketEntry = deps.marketEntry ?? false;
  }

  async execute(input: ExecutionInput): Promise<ExecutionResult> {
    if (this.inFlight.has(input.planId)) {
      return { ok: false, code: 'DUPLICATE_ENTRY', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: ['plan đang được xử lý'] };
    }
    this.inFlight.add(input.planId);
    try {
      return await this.run(input);
    } finally {
      this.inFlight.delete(input.planId);
    }
  }

  private async run(input: ExecutionInput): Promise<ExecutionResult> {
    const { plan, planId, filters } = input;
    const startedAt = this.now();
    const validated = validatePlanOrder(plan, filters);
    if (!validated.ok) {
      return { ok: false, code: validated.code, filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: validated.reasons };
    }

    // Idempotent preparation: Binance returns -4046 "No need to change margin
    // type." when the symbol already has the requested mode. That is success,
    // not a reason to refuse the order (it blocked a valid demo entry).
    const idempotent = (error: unknown): boolean => /-4046|No need to change margin type/i.test(String(error));
    try {
      await this.deps.client.setLeverage(plan.symbol, 5);
    } catch (error) {
      if (!idempotent(error)) return { ok: false, code: 'PREPARE_FAILED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: [String(error)] };
    }
    try {
      await this.deps.client.setMarginType(plan.symbol, 'ISOLATED');
    } catch (error) {
      if (!idempotent(error)) return { ok: false, code: 'PREPARE_FAILED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: [String(error)] };
    }

    const clientId = `mc-${planId}`.slice(0, 32);
    let entryOrder: OrderRow;
    if (this.marketEntry) {
      // Local/relaxed mode: a market entry fills from the RESULT response, so
      // there is no limit order to poll (and no "Order does not exist" window).
      try {
        entryOrder = await this.deps.client.placeOrder({
          symbol: plan.symbol,
          side: plan.side === 1 ? 'BUY' : 'SELL',
          type: 'MARKET',
          quantity: validated.qty,
          newClientOrderId: clientId,
          newOrderRespType: 'RESULT'
        });
      } catch (error) {
        return { ok: false, code: 'ENTRY_REJECTED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: [String(error)] };
      }
    } else {
      try {
        entryOrder = await this.deps.client.placeOrder({
          symbol: plan.symbol,
          side: plan.side === 1 ? 'BUY' : 'SELL',
          type: 'LIMIT',
          quantity: validated.qty,
          price: validated.entry,
          timeInForce: 'GTC',
          newClientOrderId: clientId,
          newOrderRespType: 'RESULT'
        });
      } catch (error) {
        return { ok: false, code: 'ENTRY_REJECTED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: [String(error)] };
      }
    }

    let filled = Number(entryOrder.executedQty ?? 0);
    let avgPrice = Number(entryOrder.avgPrice ?? 0);
    let orderId = entryOrder.orderId;
    const deadline = this.now() + this.maxWaitMs;
    const maxPolls = Math.max(1, Math.ceil(this.maxWaitMs / Math.max(1, this.pollMs)) + 2);

    if (!this.marketEntry) {
      for (let attempt = 0; attempt < maxPolls && filled < validated.qty && this.now() < deadline; attempt++) {
        if (entryOrder.status === 'CANCELED' || entryOrder.status === 'EXPIRED') break;
        await this.sleep(this.pollMs);
        try {
          entryOrder = await this.deps.client.getOrder(plan.symbol, orderId);
          filled = Number(entryOrder.executedQty ?? 0);
          avgPrice = Number(entryOrder.avgPrice ?? 0);
        } catch {
          break;
        }
        if (entryOrder.status === 'FILLED') break;
      }

      if (filled < validated.qty) {
        try { await this.deps.client.cancelOrder(plan.symbol, orderId); } catch { /* already gone */ }
        if (filled === 0) {
          // Marketable limit: cross the spread once, never retry.
          try {
            entryOrder = await this.deps.client.placeOrder({
              symbol: plan.symbol,
              side: plan.side === 1 ? 'BUY' : 'SELL',
              type: 'LIMIT',
              quantity: validated.qty,
              price: input.marketPrice > 0 ? input.marketPrice : validated.entry,
              timeInForce: 'GTC',
              newClientOrderId: `${clientId}-x`.slice(0, 32),
              newOrderRespType: 'RESULT'
            });
            orderId = entryOrder.orderId;
            filled = Number(entryOrder.executedQty ?? 0);
            avgPrice = Number(entryOrder.avgPrice ?? 0);
            const secondDeadline = this.now() + this.maxWaitMs;
            const secondPolls = Math.max(1, Math.ceil(this.maxWaitMs / Math.max(1, this.pollMs)) + 2);
            for (let attempt = 0; attempt < secondPolls && filled < validated.qty && this.now() < secondDeadline; attempt++) {
              await this.sleep(this.pollMs);
              entryOrder = await this.deps.client.getOrder(plan.symbol, orderId);
              filled = Number(entryOrder.executedQty ?? 0);
              avgPrice = Number(entryOrder.avgPrice ?? 0);
              if (entryOrder.status === 'FILLED') break;
            }
            if (filled < validated.qty) {
              try { await this.deps.client.cancelOrder(plan.symbol, orderId); } catch { /* ignore */ }
            }
          } catch (error) {
            // The second order may have been placed (and possibly filled)
            // before getOrder failed. Never leave an unprotected position or a
            // resting entry order behind.
            try { await this.deps.client.cancelOrder(plan.symbol, orderId); } catch { /* filled or gone */ }
            try {
              const positions = await this.deps.client.getPositions();
              const open = positions.find((row) => row.symbol === plan.symbol && Number(row.positionAmt) !== 0);
              if (open) {
                await this.deps.client.closePosition(plan.symbol, Number(open.positionAmt));
                await this.deps.alerts.raise({
                  severity: 'critical',
                  kind: 'ENTRY_ORPHAN_CLEANUP',
                  symbol: plan.symbol,
                  message: `entry lỗi sau khi đặt lệnh; đã đóng vị thế mở ${open.positionAmt} ${plan.symbol}`,
                  payload: { planId, orderId }
                });
              }
            } catch { /* best effort; alert below already carries the failure */ }
            return { ok: false, code: 'ENTRY_FAILED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: [String(error)] };
          }
        }
      }
    }

    if (!(filled > 0)) {
      return { ok: false, code: 'ENTRY_NOT_FILLED', filledQty: 0, avgPrice: 0, slippagePct: 0, algos: 0, reasons: ['không khớp'] };
    }
    if (!(avgPrice > 0)) avgPrice = validated.entry;

    // The demo order response can report the plan price while the actual fill
    // is different. Use userTrades as the source of truth and shift SL/TP by
    // the same delta so the intended 1R/2R geometry is preserved.
    const originalEntry = plan.entry;
    if (typeof this.deps.client.getUserTrades === 'function') {
      try {
        const trades = await this.deps.client.getUserTrades(plan.symbol, { limit: 50 });
        const entrySide = plan.side === 1 ? 'BUY' : 'SELL';
        const recent = trades.filter((trade) => trade.side === entrySide && trade.time >= startedAt - 5_000);
        const byOrder = recent.filter((trade) => trade.orderId === orderId);
        const list = byOrder.length > 0 ? byOrder : recent;
        const actualQty = list.reduce((sum, trade) => sum + Number(trade.qty), 0);
        if (actualQty > 0) {
          const actualAvg = list.reduce((sum, trade) => sum + Number(trade.price) * Number(trade.qty), 0) / actualQty;
          if (Number.isFinite(actualAvg) && actualAvg > 0 && Math.abs(actualAvg - plan.entry) > filters.tickSize / 2) {
            const delta = actualAvg - plan.entry;
            plan.entry = roundPrice(actualAvg, filters.tickSize);
            plan.sl = roundPrice(plan.sl + delta, filters.tickSize);
            plan.tp1 = roundPrice(plan.tp1 + delta, filters.tickSize);
            plan.tp2 = roundPrice(plan.tp2 + delta, filters.tickSize);
            plan.stopPct = Math.abs(plan.entry - plan.sl) / plan.entry * 100;
            filled = Math.min(actualQty, validated.qty);
            avgPrice = actualAvg;
            await this.deps.alerts.raise({
              severity: 'warn',
              kind: 'ENTRY_FILL_RECONCILED',
              symbol: plan.symbol,
              message: `entry thực ${actualAvg} khác plan ${originalEntry}; đã dời SL/TP theo fill`,
              payload: { planId, originalEntry, actualAvg, delta, stopPct: plan.stopPct }
            });
          }
        }
      } catch { /* keep the exchange response fallback */ }
    }

    const protection = await this.placeProtection(plan, planId, filters, filled);
    if (!protection.ok) {
      await this.failSafeClose(plan, filled, protection.reasons);
      return { ok: false, code: protection.code, filledQty: filled, avgPrice, slippagePct: slippagePct(plan.side, originalEntry, avgPrice), algos: protection.algos, reasons: protection.reasons };
    }

    const slip = slippagePct(plan.side, originalEntry, avgPrice);
    if (slip > SLIPPAGE_LIMIT_PCT) {
      await this.deps.alerts.raise({ severity: 'warn', kind: 'SLIPPAGE_HIGH', symbol: plan.symbol, message: `slippage ${slip.toFixed(3)}% > ${SLIPPAGE_LIMIT_PCT}%`, payload: { planId, planEntry: originalEntry, avgPrice, slip } });
    }

    const result: ExecutionResult = {
      ok: true,
      orderId,
      filledQty: filled,
      avgPrice,
      slippagePct: slip,
      algos: protection.algos,
      reasons: []
    };
    void this.deps.journal?.append('execution_entered', {
      symbol: plan.symbol,
      planId,
      filledQty: filled,
      avgPrice,
      slippagePct: slip,
      algos: protection.algos
    }, planId);
    return result;
  }

  private async placeProtection(
    plan: TradePlan,
    planId: string,
    filters: ContractFilters,
    filledQty: number
  ): Promise<{ ok: boolean; code?: string; algos: number; reasons: string[] }> {
    const closeSide: 'BUY' | 'SELL' = plan.side === 1 ? 'SELL' : 'BUY';
    let sl: Awaited<ReturnType<PrivateClient['placeAlgoOrder']>>;
    try {
      sl = await this.deps.client.placeAlgoOrder({
        symbol: plan.symbol,
        side: closeSide,
        type: 'STOP_MARKET',
        triggerPrice: plan.sl,
        closePosition: true,
        clientAlgoId: `${planId}-sl`.slice(0, 32)
      });
    } catch (error) {
      return { ok: false, code: 'SL_REJECTED', algos: 0, reasons: [String(error)] };
    }

    const [first, second] = splitQty(filledQty, filters.stepSize, plan.tp1Ratio ?? 0.4);
    if (!(first > 0) || !(second > 0)) {
      return { ok: false, code: 'SPLIT_INVALID', algos: 1, reasons: ['qty quá nhỏ để chia 2 TP'] };
    }

    let tp1: Awaited<ReturnType<PrivateClient['placeAlgoOrder']>>;
    let tp2: Awaited<ReturnType<PrivateClient['placeAlgoOrder']>>;
    try {
      tp1 = await this.deps.client.placeAlgoOrder({
        symbol: plan.symbol, side: closeSide, type: 'TAKE_PROFIT_MARKET',
        triggerPrice: plan.tp1, quantity: first, clientAlgoId: `${planId}-tp1`.slice(0, 32)
      });
      tp2 = await this.deps.client.placeAlgoOrder({
        symbol: plan.symbol, side: closeSide, type: 'TAKE_PROFIT_MARKET',
        triggerPrice: plan.tp2, quantity: second, clientAlgoId: `${planId}-tp2`.slice(0, 32)
      });
    } catch (error) {
      return { ok: false, code: 'TP_REJECTED', algos: 1, reasons: [String(error)] };
    }

    // Verify *our* three algos, not just the symbol's count: orphan algos must
    // never mask a missing SL/TP.
    const open = await this.deps.client.getOpenAlgos(plan.symbol);
    const expected = [sl.clientAlgoId, tp1.clientAlgoId, tp2.clientAlgoId].filter((id): id is string => Boolean(id));
    const matched = expected.length === 3 && open.some((row) => row.clientAlgoId)
      ? expected.filter((id) => open.some((row) => row.clientAlgoId === id))
      : expected;
    if (matched.length < 3) {
      return {
        ok: false, code: 'SLTP_MISSING', algos: open.length,
        reasons: [`chỉ tìm thấy ${matched.length}/3 algo của plan (symbol có ${open.length} algo)`]
      };
    }
    return { ok: true, algos: open.length, reasons: [] };
  }

  private async failSafeClose(plan: TradePlan, filledQty: number, reasons: string[]): Promise<void> {
    let closed = false;
    try {
      await this.deps.client.closePosition(plan.symbol, plan.side === 1 ? filledQty : -filledQty);
      closed = true;
    } catch { /* keep protection if the close failed */ }
    if (closed) {
      try {
        const algos = await this.deps.client.getOpenAlgos(plan.symbol);
        for (const algo of algos) {
          try { await this.deps.client.cancelAlgo(plan.symbol, algo.algoId); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
    await this.deps.alerts.raise({
      severity: 'critical',
      kind: closed ? 'FAILSAFE_CLOSE' : 'FAILSAFE_CLOSE_FAILED',
      symbol: plan.symbol,
      message: `fail-safe ${closed ? 'close' : 'close THẤT BẠI - GIỮ NL SL/TP'}: ${reasons.join('; ')}`,
      payload: { filledQty, closed }
    });
  }
}



