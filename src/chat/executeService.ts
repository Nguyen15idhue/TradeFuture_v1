import { config } from '../config.js';
import type { FactPack } from '../factpack.js';
import { evaluatePlan, type PlanResult } from '../rules/plan.js';
import { classifyUniverse } from '../universe.js';
import type { CommandResult } from '../commands/service.js';
import type { ExecuteDeps } from './types.js';
import type { AskService } from './askService.js';
import { recordTradeClosed } from '../execution/tradeRecord.js';
import { sameSideExposure, sideLabel } from '../execution/exposure.js';

const sideFrom = (value: string | undefined): 1 | -1 | 0 => {
  const v = (value ?? '').toLowerCase();
  if (v === 'long' || v === 'buy') return 1;
  if (v === 'short' || v === 'sell') return -1;
  return 0;
};

const planLine = (result: PlanResult): string => {
  if (!result.valid || !result.plan) return `NO_TRADE (${result.tier}): ${result.reasons.slice(0, 4).join('; ')}`;
  const p = result.plan;
  const adjusted = p.horizonAdjustedFrom ? ` | ADJUSTED ${p.horizonAdjustedFrom}h→${p.horizonHours}h` : '';
  return `${p.symbol} ${p.side === 1 ? 'LONG' : 'SHORT'} ${p.bucket} | entry ${p.entry} SL ${p.sl} TP1 ${p.tp1} TP2 ${p.tp2} | risk ${p.riskPct.toFixed(2)}% | tier ${p.tier}${adjusted}`;
};

/** G-02: only this service has the executor/private client. */
export class ExecuteService {
  constructor(
    private readonly ask: AskService,
    private readonly deps: ExecuteDeps
  ) {}

  private async envFor(symbol: string) {
    const universe = this.deps.universe as ExecuteDeps['universe'] & { getBoth?: () => Promise<{ data: { entries: import('../universe.js').UniverseEntry[]; at: number }; exec: { entries: import('../universe.js').UniverseEntry[]; at: number } }> };
    if (typeof universe.getBoth !== 'function') return undefined;
    const { data, exec } = await universe.getBoth();
    return {
      symbol,
      dataEnv: config.dataEnv,
      execEnv: config.execEnv,
      execEntries: exec.entries,
      dataEntries: data.entries,
      presence: classifyUniverse(data.entries, exec.entries),
      filtersAt: exec.at
    };
  }

  async plan(args: string[]): Promise<CommandResult> {
    const symbol = (args[0] ?? '').toUpperCase();
    const hours = Number(args[1] ?? 8);
    const side = sideFrom(args[2]);
    const playbook = (args[3] ?? '').toLowerCase() === 'bounce' ? 'BOUNCE_RECLAIM' as const : 'TREND' as const;
    if (!symbol || !Number.isFinite(hours)) return { ok: false, code: 'BAD_ARGS', reply: 'Dùng /plan <SYMBOL> <giờ> [long|short] [bounce].' };
    // One plan per symbol: a second entry would merge into the same exchange
    // position while its SL/TP belong to only one plan.
    const existing = this.deps.plans.list().find((plan) =>
      (plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER') && plan.plan.symbol === symbol
    );
    if (existing) {
      return {
        ok: false,
        code: 'POSITION_EXISTS',
        reply: `Đã có ${symbol} đang mở (${existing.id}). Đóng lệnh cũ trước khi mở lệnh mới.`
      };
    }
    const pack = await this.deps.factPack.build(symbol);
    const env = await this.envFor(symbol);
    let result: PlanResult;
    if (side !== 0) {
      result = evaluatePlan({ pack, side, horizonHours: hours, equity: this.deps.equity ?? 4855, env, playbook, allowBounce: config.bounceEnabled, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets });
    } else {
      const both = [1, -1].map((s) => evaluatePlan({ pack, side: s as 1 | -1, horizonHours: hours, equity: this.deps.equity ?? 4855, env, playbook, allowBounce: config.bounceEnabled, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets }));
      result = both.find((item) => item.valid) ?? both.sort((a, b) => b.corePass - a.corePass)[0]!;
    }
    if (!result.valid || !result.plan) {
      return {
        ok: false,
        code: 'NO_TRADE',
        reply: planLine(result),
        data: {
          tier: result.tier,
          gates: result.gates,
          softFails: result.softFails,
          reasons: result.reasons,
          horizonSuggestion: result.horizonSuggestion
        }
      };
    }
    let aiVerdict: string | undefined;
    if (this.deps.aiReview) {
      const review = await this.deps.aiReview(pack, result);
      aiVerdict = review.decision.verdict;
      if (review.decision.verdict !== 'ENTER') {
        if (!config.relaxedTrades) {
          return {
            ok: false,
            code: 'AI_NOT_APPROVED',
            reply: `AI ${review.decision.verdict}: ${review.decision.reasons.slice(0, 3).join('; ')}`,
            data: { tier: result.tier, gates: result.gates, reasons: review.decision.reasons, ai: review.decision }
          };
        }
        aiVerdict = `${review.decision.verdict}+ADVISORY`;
      }
    }
    const stored = this.deps.plans.create(result.plan, 5 * 60_000, true);
    stored.aiVerdict = aiVerdict;
    void this.deps.journal.append('plan_created', {
      factPackHash: pack.hash,
      plan: stored.plan,
      gates: result.gates,
      reasons: result.reasons,
      aiVerdict,
      aiReviewEnabled: config.ai.reviewEnabled
    }, stored.id);
    return {
      ok: true,
      reply: `${planLine(result)}\nplanId ${stored.id} (TTL 5 phút)${aiVerdict ? ` | AI ${aiVerdict}` : config.ai.reviewEnabled ? '' : ' | GATE-ONLY (AI review tắt)'}`,
      data: { planId: stored.id, plan: stored.plan, tier: result.tier, softFails: result.softFails, expiresAt: stored.expiresAt, aiVerdict, aiReviewEnabled: config.ai.reviewEnabled }
    };
  }

  async enter(planId: string): Promise<CommandResult> {
    const stored = this.deps.plans.get(planId);
    if (!stored) return { ok: false, code: 'PLAN_NOT_FOUND', reply: `Không có plan ${planId}.` };
    if (this.deps.killSwitch.status().enabled) {
      return { ok: false, code: 'KILL_SWITCH_ON', reply: 'Kill switch đang bật; không vào lệnh mới.' };
    }
    const entered = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_PAPER' || plan.status === 'ENTERED_LIVE');
    const used = entered.reduce((sum, plan) => sum + plan.plan.riskPct, 0);
    const maxOpen = this.deps.maxOpenPositions ?? config.maxOpenPositions;
    const maxRiskPct = 3;
    if (entered.length >= maxOpen || used + stored.plan.riskPct > maxRiskPct) {
      return { ok: false, code: 'RISK_BUDGET', reply: `risk đã dùng ${used.toFixed(2)}% / ${maxRiskPct}%, ${entered.length}/${maxOpen} lệnh` };
    }
    const exposure = sameSideExposure(entered, stored.plan.side, this.deps.maxSameSidePositions ?? config.maxSameSidePositions);
    if (!exposure.ok) {
      return {
        ok: false,
        code: 'SAME_SIDE_LIMIT',
        reply: `đã có ${exposure.openSameSide}/${exposure.limit} lệnh ${sideLabel(stored.plan.side)} LIVE — cùng một bet BTC-beta; đóng bớt hoặc chờ lệnh khác đóng.`
      };
    }
    let pack: FactPack;
    try {
      pack = await this.deps.factPack.build(stored.plan.symbol);
    } catch {
      return { ok: false, code: 'FACT_PACK_UNAVAILABLE', reply: `Không lấy được dữ liệu ${stored.plan.symbol}.` };
    }
    const price = pack.price.last;

    if (this.deps.paper === false) {
      if (!this.deps.executor) return { ok: false, code: 'LIVE_EXECUTION_NOT_READY', reply: 'Live mode nhưng thiếu private client/executor.' };
      if (!pack.contract) return { ok: false, code: 'FILTER_MISSING', reply: 'Thiếu contract filters.' };
      const execution = await this.deps.executor.execute({
        plan: stored.plan,
        planId,
        filters: {
          tickSize: pack.contract.tickSize,
          stepSize: pack.contract.stepSize,
          minQty: pack.contract.minQty ?? 0,
          maxQty: pack.contract.maxQty ?? undefined,
          minNotional: pack.contract.minNotional
        },
        marketPrice: (await this.deps.execPrice?.(stored.plan.symbol, stored.plan.side).catch(() => null)) || price
      });
      if (!execution.ok) {
        void this.deps.journal.append('execution_failed', { code: execution.code, reasons: execution.reasons }, planId);
        return { ok: false, code: execution.code, reply: `${execution.code}: ${execution.reasons.slice(0, 3).join('; ')}`, data: execution };
      }
      const marked = this.deps.plans.markLive(planId, execution.avgPrice);
      if (!marked.ok) return { ok: false, code: marked.code, reply: `${marked.code}: không đánh dấu được plan.` };
      void this.deps.journal.append('live_entered', { price: execution.avgPrice, execution }, planId);
      return {
        ok: true,
        reply: `LIVE_ENTERED ${stored.plan.symbol} ${stored.plan.side === 1 ? 'LONG' : 'SHORT'} qty ${execution.filledQty} @ ${execution.avgPrice} | slippage ${execution.slippagePct.toFixed(3)}% | algos ${execution.algos}`,
        data: { planId, status: 'ENTERED_LIVE', execution }
      };
    }

    const result = this.deps.plans.enter(planId, price, 'paper');
    if (!result.ok) return { ok: false, code: result.code, reply: `${result.code}: không vào lệnh (${planId}).` };
    void this.deps.journal.append('paper_entered', { price, plan: stored.plan }, planId);
    return {
      ok: true,
      reply: `PAPER_ENTERED ${stored.plan.symbol} ${stored.plan.side === 1 ? 'LONG' : 'SHORT'} qty ${stored.plan.qty} @ ${price}${result.already ? ' (đã enter trước đó)' : ''}`,
      data: { planId, status: result.stored?.status, already: result.already ?? false, price }
    };
  }

  async close(symbol: string): Promise<CommandResult> {
    if (!this.deps.privateClient) return { ok: false, code: 'EXCHANGE_UNAVAILABLE', reply: 'Thiếu API key để đóng vị thế.' };
    const before = await this.deps.privateClient.getPositions().catch(() => []);
    const position = before.find((row) => row.symbol === symbol);
    const mark = position && Number(position.markPrice) > 0 ? Number(position.markPrice) : null;
    const result = await this.deps.privateClient.closeSymbol(symbol);
    // Keep plans, history and exchange in sync: a closed position must leave a
    // full trade_closed record and must not stay ENTERED_LIVE (orphan risk).
    const plans = result.closed
      ? this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' && plan.plan.symbol === symbol)
      : [];
    for (const plan of plans) {
      await recordTradeClosed({
        journal: this.deps.journal,
        client: this.deps.privateClient,
        stored: plan,
        reason: 'CLOSED_MANUAL',
        closedAt: Date.now(),
        source: 'manual',
        exitPrice: mark,
        priceBasis: mark ? 'mark' : 'exchange'
      }).catch(() => null);
      await this.deps.plans.cancel(plan.id, 'CLOSED_MANUAL');
    }
    return {
      ok: result.closed,
      code: result.closed ? undefined : 'NO_POSITION',
      reply: `Đóng ${symbol}: closed=${result.closed} algos=${result.cancelledAlgos}${plans.length ? ` plans=${plans.length}` : ''}`,
      data: { ...result, cancelledPlans: plans.map((plan) => plan.id) }
    };
  }

  status(): Promise<CommandResult> {
    return this.ask.status();
  }

  risk(): Promise<CommandResult> {
    return this.ask.risk();
  }

  previewEnter(planId: string): { ok: boolean; code?: string; preview?: { symbol: string; planId: string; side: 'LONG' | 'SHORT'; qty: number; riskPct: number; sl: number; tp1: number; tp2: number; tier: string } } {
    const stored = this.deps.plans.get(planId);
    if (!stored) return { ok: false, code: 'PLAN_NOT_FOUND' };
    const plan = stored.plan;
    return {
      ok: true,
      preview: {
        symbol: plan.symbol,
        planId,
        side: plan.side === 1 ? 'LONG' : 'SHORT',
        qty: plan.qty,
        riskPct: plan.riskPct,
        sl: plan.sl,
        tp1: plan.tp1,
        tp2: plan.tp2,
        tier: plan.tier
      }
    };
  }

  previewClose(symbol: string): { symbol: string } {
    return { symbol };
  }
}
