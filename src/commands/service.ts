import { config } from '../config.js';
import type { FactPack } from '../factpack.js';
import type { PrivateClient } from '../exchange/private.js';
import { evaluatePlan, type PlanResult } from '../rules/plan.js';
import { parseCommand, type ParsedCommand } from './parser.js';
import type { PlanStore } from './planStore.js';
import type { UniverseScanner } from './scan.js';
import { classifyUniverse, type UniverseService } from '../universe.js';
import type { FactPackService } from '../factpack.js';
import { answerFromPack, resolveSymbol } from './ask.js';
import type { ExecutionService } from '../execution/executor.js';
import type { KillSwitch } from '../execution/killSwitch.js';
import type { Journal } from '../journal.js';
import type { SlowClock } from '../slowClock.js';
import type { AnalystMemo, CriticMemo } from '../ai/schema.js';
import type { NumericCheck } from '../ai/numeric.js';
import { breadthStore } from '../breadth.js';
import { recordTradeClosed } from '../execution/tradeRecord.js';
import { sameSideExposure, sideLabel } from '../execution/exposure.js';

export interface CommandResult {
  ok: boolean;
  code?: string;
  reply: string;
  data?: unknown;
}

export interface AiDecisionView {
  verdict: string;
  reasons: string[];
  requiresConfirm: boolean;
}

export type AiReviewFn = (pack: FactPack, planResult: PlanResult) => Promise<{
  decision: AiDecisionView;
  analyst?: AnalystMemo;
  critic?: CriticMemo;
  numeric?: NumericCheck;
}>;

export interface CommandDeps {
  universe: UniverseService;
  factPack: FactPackService;
  plans: PlanStore;
  scanner: UniverseScanner;
  privateClient: PrivateClient | null;
  aiReview?: AiReviewFn;
  equity?: number;
  paper?: boolean;
  executor?: ExecutionService | null;
  killSwitch?: KillSwitch;
  journal?: Journal;
  /** Price from EXEC_ENV at order time (demo mark/last can diverge from data env). */
  execPrice?: (symbol: string, side: 1 | -1) => Promise<number | null>;
  /** Override MAX_SAME_SIDE_POSITIONS (tests); defaults to config. */
  maxSameSidePositions?: number;
  /** Override MAX_OPEN_POSITIONS (tests); defaults to config. */
  maxOpenPositions?: number;
  /** F-03: slow-data version for the SSE snapshot / UI cache policy. */
  slowClock?: SlowClock;
  /** Testable clock for cache/TTL decisions. */
  now?: () => number;
}

const sideFrom = (value: string | undefined): 1 | -1 | 0 => {
  const v = (value ?? '').toLowerCase();
  if (v === 'long' || v === 'buy') return 1;
  if (v === 'short' || v === 'sell') return -1;
  return 0;
};

const planLine = (result: PlanResult): string => {
  if (!result.valid || !result.plan) return `NO_TRADE: ${result.reasons.slice(0, 4).join('; ')}`;
  const p = result.plan;
  const adjusted = p.horizonAdjustedFrom ? ` | ADJUSTED ${p.horizonAdjustedFrom}h→${p.horizonHours}h` : '';
  return `${p.symbol} ${p.side === 1 ? 'LONG' : 'SHORT'} ${p.bucket} | entry ${p.entry} SL ${p.sl} TP1 ${p.tp1} TP2 ${p.tp2} | risk ${p.riskPct.toFixed(2)}% feeR ${p.feeR.toFixed(3)} funding ${p.fundingCostR.toFixed(3)}R | tier ${p.tier}${adjusted}`;
};

export class CommandService {
  private scanCache: { at: number; key: string; rows: Awaited<ReturnType<UniverseScanner['scan']>>; total: number } | null = null;

  constructor(private readonly deps: CommandDeps) {}

  async execute(input: string): Promise<CommandResult> {
    return this.dispatch(parseCommand(input));
  }

  async dispatch(parsed: ParsedCommand): Promise<CommandResult> {
    if (parsed.kind === 'free_text') {
      return { ok: false, code: 'FREE_TEXT', reply: 'Chat tự do không đặt lệnh. Dùng /help để xem command.' };
    }
    if (parsed.kind === 'invalid') {
      return { ok: false, code: 'INVALID_COMMAND', reply: `${parsed.reason}. Dùng /help.` };
    }
    switch (parsed.name) {
      case 'allsymbol': return this.allSymbol(parsed.args);
      case 'onesymbol': return this.oneSymbol(parsed.args);
      case 'plan': return this.plan(parsed.args);
      case 'enter': return this.enter(parsed.args);
      case 'ask': return this.ask(parsed.args);
      case 'status': return this.status();
      case 'close': return this.close(parsed.args);
      case 'risk': return this.risk();
      case 'scout': return { ok: false, code: 'USE_CHAT', reply: 'Dùng chat /scout (ASK/EXECUTE) để xếp hạng kèo.' };
      case 'help': return this.help();
    }
  }

  /** Feed P1 presence into P3 env guard so a plan cannot target a non-tradeable symbol. */
  private async envFor(symbol: string) {
    const universe = this.deps.universe as UniverseService & { getBoth?: () => Promise<{ data: { entries: import('../universe.js').UniverseEntry[]; at: number }; exec: { entries: import('../universe.js').UniverseEntry[]; at: number } }> };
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

  private async allSymbol(args: string[]): Promise<CommandResult> {
    const limitArg = args.find((arg) => arg.startsWith('--limit='));
    const rowsArg = args.find((arg) => arg.startsWith('--rows='));
    const hoursArg = args.find((arg) => arg.startsWith('--hours='));
    const force = args.includes('--refresh');
    const rowLimit = Math.max(1, Math.min(300, Number(rowsArg?.split('=')[1] ?? 50) || 50));
    const hours = Math.max(1, Math.min(48, Number(hoursArg?.split('=')[1] ?? 8) || 8));
    const snapshot = await this.deps.universe.get(config.scanEnv);
    const key = `${config.scanEnv}:${limitArg ?? 'all'}:${hours}`;
    const now = this.deps.now?.() ?? Date.now();
    if (!force && this.scanCache && this.scanCache.key === key && now - this.scanCache.at < 60_000) {
      const cached = this.scanCache;
      const top = cached.rows.slice(0, 10).map((row) => `${row.symbol} ${row.side} ${row.pass}/7 fail=${row.fails.join(',') || '-'}`);
      return {
        ok: true,
        reply: `Quét ${cached.rows.length}/${cached.total} symbol (${hours}h, cache 60s).\n${top.join('\n')}`,
        data: {
          asOf: cached.at,
          stale: now - cached.at > config.dataFreshnessMs,
          hours,
          gateCount: cached.rows[0]?.gates?.length ?? 7,
          gates: cached.rows[0]?.gates ?? [],
          scanned: cached.rows.length,
          total: cached.total,
          rows: cached.rows.slice(0, rowLimit)
        }
      };
    }
    const limit = limitArg ? Number(limitArg.split('=')[1]) : snapshot.entries.length;
    const rows = await this.deps.scanner.scan(snapshot.entries, { limit: Number.isFinite(limit) ? limit : snapshot.entries.length, concurrency: 16, hours });
    this.scanCache = { at: now, key, rows, total: snapshot.entries.length };
    breadthStore.record(rows, hours, now);
    this.deps.slowClock?.bump();
    const top = rows.slice(0, 10).map((row) => `${row.symbol} ${row.side} ${row.pass}/7 fail=${row.fails.join(',') || '-'}`);
    return {
      ok: true,
      reply: `Quét ${rows.length}/${snapshot.entries.length} symbol (${hours}h, fast scan).\n${top.join('\n')}`,
      data: {
        asOf: now,
        stale: false,
        hours,
        gateCount: rows[0]?.gates?.length ?? 7,
        gates: rows[0]?.gates ?? [],
        universe: snapshot.counts,
        scanned: rows.length,
        limit,
        rows: rows.slice(0, rowLimit)
      }
    };
  }

  private async oneSymbol(args: string[]): Promise<CommandResult> {
    const symbol = (args[0] ?? '').toUpperCase();
    const hours = Number(args[1] ?? 8);
    if (!symbol) return { ok: false, code: 'SYMBOL_REQUIRED', reply: 'Dùng /onesymbol <SYMBOL> [giờ].' };
    const pack = await this.deps.factPack.build(symbol);
    const env = await this.envFor(symbol);
    const results = [
      evaluatePlan({ pack, side: 1, horizonHours: hours, equity: this.deps.equity ?? 4855, env, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets }),
      evaluatePlan({ pack, side: -1, horizonHours: hours, equity: this.deps.equity ?? 4855, env, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets })
    ];
    const valid = results.find((result) => result.valid);
    const chosen = valid ?? [...results].sort((a, b) => b.corePass - a.corePass)[0]!;
    let ai: AiDecisionView | undefined;
    if (chosen.valid && this.deps.aiReview) ai = (await this.deps.aiReview(pack, chosen)).decision;
    const gateLine = chosen.gates.map((gate) => `${gate.id}:${gate.pass ? 'ok' : 'fail'}`).join(' ');
    return {
      ok: chosen.valid,
      code: chosen.valid ? undefined : 'NO_TRADE',
      reply: `${pack.symbol} ${hours}h | ${gateLine}\n${planLine(chosen)}${ai ? `\nAI: ${ai.verdict} (${ai.reasons.slice(0, 2).join('; ')})` : ''}`,
      data: { symbol: pack.symbol, gates: chosen.gates, plan: chosen.plan, reasons: chosen.reasons, ai }
    };
  }

  private async plan(args: string[]): Promise<CommandResult> {
    const symbol = (args[0] ?? '').toUpperCase();
    const hours = Number(args[1] ?? 8);
    const side = sideFrom(args[2]);
    const playbook = (args[3] ?? '').toLowerCase() === 'bounce' ? 'BOUNCE_RECLAIM' as const : 'TREND' as const;
    if (!symbol || !Number.isFinite(hours)) return { ok: false, code: 'BAD_ARGS', reply: 'Dùng /plan <SYMBOL> <giờ> [long|short] [bounce].' };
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
      return { ok: false, code: 'NO_TRADE', reply: planLine(result), data: { gates: result.gates, reasons: result.reasons } };
    }
    // A plan is not enterable until AI has reviewed it (P4-07 requiresConfirm).
    // In relaxed trader mode a VETO/unavailable review is advisory: the ticket
    // is code-built and the user explicitly asked for a trade.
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
            data: { gates: result.gates, reasons: review.decision.reasons, ai: review.decision }
          };
        }
        aiVerdict = `${review.decision.verdict}+ADVISORY`;
      }
    }
    const stored = this.deps.plans.create(result.plan, 5 * 60_000, true);
    stored.aiVerdict = aiVerdict;
    void this.deps.journal?.append('plan_created', {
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
      data: { planId: stored.id, plan: stored.plan, expiresAt: stored.expiresAt, aiVerdict, aiReviewEnabled: config.ai.reviewEnabled }
    };
  }

  private async enter(args: string[]): Promise<CommandResult> {
    const planId = args[0] ?? '';
    const stored = this.deps.plans.get(planId);
    if (!stored) return { ok: false, code: 'PLAN_NOT_FOUND', reply: `Không có plan ${planId}.` };
    if (this.deps.killSwitch?.status().enabled) {
      return { ok: false, code: 'KILL_SWITCH_ON', reply: 'Kill switch đang bật; không vào lệnh mới.' };
    }
    const entered = this.deps.plans.list().filter((p) => p.status === 'ENTERED_PAPER' || p.status === 'ENTERED_LIVE');
    const used = entered.reduce((sum, p) => sum + p.plan.riskPct, 0);
    // MAX_OPEN_POSITIONS is ops-owned (default 5 = one more than the rules' 4).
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
    let pack;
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
        void this.deps.journal?.append('execution_failed', { code: execution.code, reasons: execution.reasons }, planId);
        return { ok: false, code: execution.code, reply: `${execution.code}: ${execution.reasons.slice(0, 3).join('; ')}`, data: execution };
      }
      const marked = this.deps.plans.markLive(planId, execution.avgPrice);
      if (!marked.ok) return { ok: false, code: marked.code, reply: `${marked.code}: không đánh dấu được plan.` };
      void this.deps.journal?.append('live_entered', { price: execution.avgPrice, execution }, planId);
      return {
        ok: true,
        reply: `LIVE_ENTERED ${stored.plan.symbol} ${stored.plan.side === 1 ? 'LONG' : 'SHORT'} qty ${execution.filledQty} @ ${execution.avgPrice} | slippage ${execution.slippagePct.toFixed(3)}% | algos ${execution.algos}`,
        data: { planId, status: 'ENTERED_LIVE', execution }
      };
    }

    const result = this.deps.plans.enter(planId, price, 'paper');
    if (!result.ok) return { ok: false, code: result.code, reply: `${result.code}: không vào lệnh (${planId}).` };
    void this.deps.journal?.append('paper_entered', { price, plan: stored.plan }, planId);
    return {
      ok: true,
      reply: `PAPER_ENTERED ${stored.plan.symbol} ${stored.plan.side === 1 ? 'LONG' : 'SHORT'} qty ${stored.plan.qty} @ ${price}${result.already ? ' (đã enter trước đó)' : ''}`,
      data: { planId, status: result.stored?.status, already: result.already ?? false, price }
    };
  }

  private async ask(args: string[]): Promise<CommandResult> {
    const question = args.join(' ').trim();
    const symbol = resolveSymbol(question);
    if (!symbol) return { ok: false, code: 'OUT_OF_SCOPE', reply: 'Chỉ trả lời câu hỏi có symbol dạng BTCUSDT.' };
    try {
      const pack = await this.deps.factPack.build(symbol);
      const answer = answerFromPack(pack, question);
      return { ok: answer.ok, code: answer.code, reply: answer.answer, data: { symbol, session: pack.context.session.session } };
    } catch (error) {
      return { ok: false, code: 'FACT_PACK_UNAVAILABLE', reply: `Không lấy được dữ liệu ${symbol}.` };
    }
  }

  private async status(): Promise<CommandResult> {
    if (!this.deps.privateClient) return { ok: false, code: 'EXCHANGE_UNAVAILABLE', reply: 'Thiếu API key để đọc vị thế.' };
    const client = this.deps.privateClient;
    const positions = await client.getPositions();
    // The demo all-symbol /openAlgoOrders can hang or return [] while per-symbol
    // orders exist; bound it and fall back so /status is not wrong or slow.
    let algos: Awaited<ReturnType<PrivateClient['getOpenAlgos']>> = [];
    try {
      algos = await client.getOpenAlgos(undefined, { timeoutMs: 4_000, retries: 0 });
    } catch {
      algos = [];
    }
    if (!algos.length) {
      const live = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER');
      const symbols = new Set<string>([...positions.map((row) => row.symbol), ...live.map((plan) => plan.plan.symbol)]);
      const lists = await Promise.all([...symbols].map((symbol) =>
        client.getOpenAlgos(symbol, { timeoutMs: 15_000, retries: 0 }).catch(() => [])
      ));
      algos = lists.flat();
    }
    return {
      ok: true,
      reply: `Positions ${positions.length} | Algos ${algos.length} | Plans ${this.deps.plans.list().filter((plan) => plan.status === 'NEW').length} NEW`,
      data: { asOf: this.deps.now?.() ?? Date.now(), stale: false, positions, algos, plans: this.deps.plans.list() }
    };
  }

  private async close(args: string[]): Promise<CommandResult> {
    const symbol = (args[0] ?? '').toUpperCase();
    if (!this.deps.privateClient) return { ok: false, code: 'EXCHANGE_UNAVAILABLE', reply: 'Thiếu API key để đóng vị thế.' };
    const before = await this.deps.privateClient.getPositions().catch(() => []);
    const position = before.find((row) => row.symbol === symbol);
    const mark = position && Number(position.markPrice) > 0 ? Number(position.markPrice) : null;
    const result = await this.deps.privateClient.closeSymbol(symbol);
    // Closing the position must also close its plan and write a full trade
    // record; otherwise it stays ENTERED_LIVE and the history is lost.
    const plans = result.closed
      ? this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_LIVE' && plan.plan.symbol === symbol)
      : [];
    const closedAt = this.deps.now?.() ?? Date.now();
    for (const plan of plans) {
      await recordTradeClosed({
        journal: this.deps.journal,
        client: this.deps.privateClient,
        stored: plan,
        reason: 'CLOSED_MANUAL',
        closedAt,
        source: 'manual',
        exitPrice: mark,
        priceBasis: mark ? 'mark' : 'exchange'
      }).catch(() => null);
      await this.deps.plans.cancel(plan.id, 'CLOSED_MANUAL');
    }
    return {
      ok: true,
      reply: `Đóng ${symbol}: closed=${result.closed} algos=${result.cancelledAlgos}${plans.length ? ` plans=${plans.length}` : ''}`,
      data: { ...result, cancelledPlans: plans.map((plan) => plan.id) }
    };
  }

  private async risk(): Promise<CommandResult> {
    const entered = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_PAPER' || plan.status === 'ENTERED_LIVE');
    const used = entered.reduce((sum, plan) => sum + plan.plan.riskPct, 0);
    const remaining = Math.max(0, 3 - used);
    return {
      ok: true,
      reply: `Risk đã dùng ${used.toFixed(2)}% / 3% | còn ${remaining.toFixed(2)}% | lệnh ${entered.length}`,
      data: { asOf: this.deps.now?.() ?? Date.now(), stale: false, usedRiskPct: used, remainingRiskPct: remaining, positions: entered.length, equity: this.deps.equity ?? 4855, plans: entered.map((plan) => ({ id: plan.id, symbol: plan.plan.symbol, side: plan.plan.side, riskPct: plan.plan.riskPct, status: plan.status })) }
    };
  }

  private help(): CommandResult {
    return {
      ok: true,
      reply: [
        '/allsymbol [--limit=N] — quét universe',
        '/onesymbol <SYM> [giờ] — fact pack + AI',
        '/plan <SYM> <giờ> [long|short] — tạo plan',
        '/enter <planId> — paper enter (idempotent)',
        '/ask <câu hỏi có SYM> — hỏi dữ liệu',
        '/status — vị thế/lệnh treo',
        '/close <SYM> — đóng vị thế + dọn algo',
        '/risk — hạn mức'
      ].join('\n')
    };
  }
}
