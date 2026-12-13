import { config } from '../config.js';
import type { FactPack } from '../factpack.js';
import { evaluatePlan, type PlanResult, type PlanTier } from '../rules/plan.js';
import { bucketFor } from '../rules/config.js';
import { answerFromPack, resolveSymbol } from '../commands/ask.js';
import type { CommandResult } from '../commands/service.js';
import { breadthStore } from '../breadth.js';
import { answerKnowledge } from './knowledge.js';
import { searchExternal } from './external.js';
import type { AskDeps } from './types.js';

export interface ScoutItem {
  rank: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  preferredHorizon: number;
  tier: PlanTier;
  thesis: string;
  whyNow: string;
  whyNotWait: string;
  whatWouldMakeItValid: string[];
  observation: {
    instrument: { price: FactPack['price']; structure: FactPack['structure']; flow: FactPack['flow']; derivatives: FactPack['derivatives']; liquidity: FactPack['liquidity'] };
    market: FactPack['context']['market'];
    external: { news: FactPack['context']['news']; newsStatus: FactPack['context']['newsStatus']; session: FactPack['context']['session'] };
  };
  risks: string[];
  invalidation: string;
  confidence: number;
  citations: string[];
  softFails: PlanResult['softFails'];
}

const arg = (args: string[], name: string, fallback: number): number => {
  const found = args.find((value) => value.startsWith(`--${name}=`));
  const parsed = Number(found?.split('=')[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const planLine = (result: PlanResult): string => {
  if (!result.plan) return `NO_TRADE (${result.tier}): ${result.reasons.slice(0, 4).join('; ')}`;
  const plan = result.plan;
  return `${plan.symbol} ${plan.side === 1 ? 'LONG' : 'SHORT'} ${plan.bucket} | entry ${plan.entry} SL ${plan.sl} TP1 ${plan.tp1} TP2 ${plan.tp2} | risk ${plan.riskPct.toFixed(2)}% | tier ${plan.tier}`;
};

const observationOf = (pack: FactPack) => ({
  instrument: {
    price: pack.price,
    structure: pack.structure,
    flow: pack.flow,
    derivatives: pack.derivatives,
    liquidity: pack.liquidity
  },
  market: pack.context.market,
  external: {
    news: pack.context.news,
    newsStatus: pack.context.newsStatus,
    session: pack.context.session
  }
});

/**
 * G-02: ASK is read-only by construction. This class has no executor/privateClient
 * in its dependency type, so a prompt injection cannot reach an order method.
 */
export class AskService {
  private scanCache: { at: number; key: string; rows: Awaited<ReturnType<AskDeps['scanner']['scan']>>; total: number } | null = null;

  constructor(private readonly deps: AskDeps) {}

  private async envFor(symbol: string) {
    const universe = this.deps.universe as AskDeps['universe'] & { getBoth?: () => Promise<{ data: { entries: import('../universe.js').UniverseEntry[]; at: number }; exec: { entries: import('../universe.js').UniverseEntry[]; at: number } }> };
    if (typeof universe.getBoth !== 'function') return undefined;
    const { data, exec } = await universe.getBoth();
    return {
      symbol,
      dataEnv: config.dataEnv,
      execEnv: config.execEnv,
      execEntries: exec.entries,
      dataEntries: data.entries,
      presence: (await import('../universe.js')).classifyUniverse(data.entries, exec.entries),
      filtersAt: exec.at
    };
  }

  async allSymbol(args: string[]): Promise<CommandResult> {
    const limitArg = args.find((value) => value.startsWith('--limit='));
    const rowsArg = args.find((value) => value.startsWith('--rows='));
    const hoursArg = args.find((value) => value.startsWith('--hours='));
    const force = args.includes('--refresh');
    const rowLimit = Math.max(1, Math.min(300, Number(rowsArg?.split('=')[1] ?? 50) || 50));
    const hours = Math.max(1, Math.min(48, Number(hoursArg?.split('=')[1] ?? 8) || 8));
    if (this.deps.scan) {
      const limit = limitArg ? Number(limitArg.split('=')[1]) : 0;
      const outcome = await this.deps.scan.run({ hours, limit: Number.isFinite(limit) ? limit : 0, refresh: force });
      const top = outcome.rows.slice(0, 10).map((row) => `${row.symbol} ${row.side} ${row.pass}/7 fail=${row.fails.join(',') || '-'}`);
      return {
        ok: outcome.ok,
        code: outcome.ok ? undefined : 'SCAN_FAILED',
        reply: outcome.ok
          ? `Quét ${outcome.rows.length}/${outcome.total} symbol (${hours}h, shared scan).\n${top.join('\n')}`
          : `Quét lỗi: ${outcome.error ?? 'unknown'}`,
        data: {
          asOf: outcome.at,
          stale: false,
          hours,
          gates: outcome.rows[0]?.gates ?? [],
          scanned: outcome.rows.length,
          total: outcome.total,
          rows: outcome.rows.slice(0, rowLimit),
          error: outcome.error
        }
      };
    }
    const snapshot = await this.deps.universe.get(config.scanEnv);
    const key = `${config.scanEnv}:${limitArg ?? 'all'}:${hours}`;
    const now = Date.now();
    if (!force && this.scanCache && this.scanCache.key === key && now - this.scanCache.at < 60_000) {
      const cached = this.scanCache;
      return {
        ok: true,
        reply: `Quét ${cached.rows.length}/${cached.total} symbol (${hours}h, cache 60s).`,
        data: { asOf: cached.at, stale: now - cached.at > config.dataFreshnessMs, hours, rows: cached.rows.slice(0, rowLimit) }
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
      reply: `Quét ${rows.length}/${snapshot.entries.length} symbol (${hours}h).\n${top.join('\n')}`,
      data: { asOf: now, stale: false, hours, gates: rows[0]?.gates ?? [], scanned: rows.length, total: snapshot.entries.length, rows: rows.slice(0, rowLimit) }
    };
  }

  async oneSymbol(args: string[]): Promise<CommandResult> {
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
    let ai;
    if (chosen.valid && this.deps.aiReview) ai = (await this.deps.aiReview(pack, chosen)).decision;
    const gateLine = chosen.gates.map((gate) => `${gate.id}:${gate.pass ? 'ok' : 'fail'}`).join(' ');
    return {
      ok: chosen.valid,
      code: chosen.valid ? undefined : 'NO_TRADE',
      reply: `${pack.symbol} ${hours}h | ${gateLine}\n${planLine(chosen)}${ai ? `\nAI: ${ai.verdict} (${ai.reasons.slice(0, 2).join('; ')})` : ''}`,
      data: { symbol: pack.symbol, hours, gates: chosen.gates, plan: chosen.plan, tier: chosen.tier, softFails: chosen.softFails, reasons: chosen.reasons, observation: observationOf(pack), ai }
    };
  }

  async ask(args: string[]): Promise<CommandResult> {
    const question = args.join(' ').trim();
    const symbol = resolveSymbol(question);
    if (!symbol) return { ok: false, code: 'OUT_OF_SCOPE', reply: 'Chỉ trả lời câu hỏi có symbol dạng BTCUSDT.' };
    try {
      const pack = await this.deps.factPack.build(symbol);
      const answer = answerFromPack(pack, question);
      return { ok: answer.ok, code: answer.code, reply: answer.answer, data: { symbol, observation: observationOf(pack) } };
    } catch {
      return { ok: false, code: 'FACT_PACK_UNAVAILABLE', reply: `Không lấy được dữ liệu ${symbol}.` };
    }
  }

  async status(): Promise<CommandResult> {
    if (!this.deps.positions) return { ok: false, code: 'EXCHANGE_UNAVAILABLE', reply: 'Thiếu API key để đọc vị thế.' };
    const { positions, algos } = await this.deps.positions();
    return {
      ok: true,
      reply: `Positions ${positions.length} | Algos ${algos.length} | Plans ${this.deps.plans.list().filter((plan) => plan.status === 'NEW').length} NEW`,
      data: { asOf: Date.now(), stale: false, positions, algos, plans: this.deps.plans.list() }
    };
  }

  async risk(): Promise<CommandResult> {
    const entered = this.deps.plans.list().filter((plan) => plan.status === 'ENTERED_PAPER' || plan.status === 'ENTERED_LIVE');
    const used = entered.reduce((sum, plan) => sum + plan.plan.riskPct, 0);
    const remaining = Math.max(0, 3 - used);
    return {
      ok: true,
      reply: `Risk đã dùng ${used.toFixed(2)}% / 3% | còn ${remaining.toFixed(2)}% | lệnh ${entered.length}`,
      data: { asOf: Date.now(), stale: false, usedRiskPct: used, remainingRiskPct: remaining, positions: entered.length, equity: this.deps.equity ?? 4855, plans: entered.map((plan) => ({ id: plan.id, symbol: plan.plan.symbol, side: plan.plan.side, riskPct: plan.plan.riskPct, status: plan.status })) }
    };
  }

  async scout(args: string[]): Promise<CommandResult> {
    const hours = Math.max(1, Math.min(48, arg(args, 'hours', 12)));
    const top = Math.max(1, Math.min(10, arg(args, 'top', 5)));
    const classArg = args.find((value) => value.startsWith('--class='))?.split('=')[1] ?? 'both';
    let rows: Awaited<ReturnType<AskDeps['scanner']['scan']>>;
    if (this.deps.scan) {
      const outcome = await this.deps.scan.run({ hours, limit: 300 });
      if (!outcome.ok) {
        return { ok: false, code: 'SCAN_FAILED', reply: `Quét lỗi: ${outcome.error ?? 'unknown'}`, data: { items: [] } };
      }
      rows = outcome.rows;
    } else {
      const snapshot = await this.deps.universe.get(config.execEnv);
      rows = await this.deps.scanner.scan(snapshot.entries, { limit: 300, concurrency: 16, hours });
    }
    const filtered = rows.filter((row) =>
      row.side !== 'NONE'
      && row.pass >= 5
      && (classArg === 'both' || row.class === classArg)
    );
    if (filtered.length === 0) {
      return { ok: true, reply: `Không có kèo ≥5/7 trong ${hours}h${classArg === 'tradfi' ? ' (TradFi có thể ngoài phiên)' : ''}.`, data: { items: [] } };
    }
    if (!this.deps.aiReview) {
      return { ok: false, code: 'AI_UNAVAILABLE', reply: 'Chưa cấu hình AI provider; /scout cần AI để xếp hạng.', data: { items: [] } };
    }

    const items: ScoutItem[] = [];
    let tradfiClosed = false;
    for (const row of filtered.slice(0, top * 3)) {
      if (items.length >= top) break;
      let pack: FactPack;
      try {
        pack = await this.deps.factPack.build(row.symbol);
      } catch {
        continue;
      }
      if (!pack.context.session.tradfiOpen) tradfiClosed = true;
      const side = row.side === 'SHORT' ? -1 : 1;
      const result = evaluatePlan({ pack, side, horizonHours: hours, equity: this.deps.equity ?? 4855, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets });
      if (result.tier === 'NO_TRADE') continue;
      const review = await this.deps.aiReview(pack, result);
      if (review.decision.reasons.some((reason) => reason.toLowerCase().includes('ai unavailable'))) {
        return { ok: false, code: 'AI_UNAVAILABLE', reply: 'AI provider không khả dụng; /scout cần AI để xếp hạng.', data: { items: [] } };
      }
      if (review.decision.verdict === 'NO_TRADE') continue;
      const analyst = review.analyst;
      const whatWouldMakeItValid = result.softFails.map((gate) => `${gate.id}: ${gate.reason ?? 'fail'}`);
      if (result.horizonSuggestion) whatWouldMakeItValid.push(`horizon ${result.horizonSuggestion.hours}h`);
      items.push({
        rank: items.length + 1,
        symbol: row.symbol,
        side: side === 1 ? 'LONG' : 'SHORT',
        preferredHorizon: hours,
        tier: result.tier,
        thesis: analyst?.thesis ?? planLine(result),
        whyNow: analyst?.whyNow ?? '',
        whyNotWait: analyst?.whyNotWait ?? '',
        whatWouldMakeItValid,
        observation: observationOf(pack),
        risks: analyst?.risks ?? ['thiếu dữ liệu AI', 'reach có thể fail', 'news có thể xấu'],
        invalidation: analyst?.invalidation ?? 'cấu trúc gãy',
        confidence: analyst?.confidence ?? 0,
        citations: analyst?.citations ?? ['price.last', 'context.market.btcChg1h', 'context.newsStatus'],
        softFails: result.softFails
      });
    }
    if (items.length === 0) {
      if (classArg === 'tradfi' && tradfiClosed) {
        return { ok: true, reply: 'TradFi đang ngoài phiên (US session 14:30–21:00 UTC); không có kèo để xếp hạng.', data: { items: [] } };
      }
      return { ok: true, reply: `Có ${filtered.length} near-miss nhưng AI không duyệt kèo nào.`, data: { items: [] } };
    }
    return {
      ok: true,
      reply: items.map((item) => `${item.rank}. ${item.symbol} ${item.side} ${item.tier} ${item.preferredHorizon}h — ${item.thesis}`).join('\n'),
      data: { hours, class: classArg, items, citations: [...new Set(items.flatMap((item) => item.citations))].slice(0, 6) }
    };
  }

  async data(message: string): Promise<CommandResult> {
    const hoursMatch = message.match(/(\d{1,2})\s*(?:h|giờ|gio)/i);
    const hours = hoursMatch ? Math.max(1, Math.min(48, Number(hoursMatch[1]))) : 12;
    if (/(quét|quet|lệnh tốt nhất|lenh tot nhat|top|scout)/i.test(message)) {
      const classArg = /(tradfi|chứng khoán|chung khoan)/i.test(message) ? 'tradfi' : /(crypto|coin)/i.test(message) ? 'crypto' : 'both';
      return this.scout([`--hours=${hours}`, `--class=${classArg}`]);
    }
    let symbol = resolveSymbol(message);
    if (!symbol) {
      try {
        const snapshot = await this.deps.universe.get(config.execEnv);
        const upper = message.toUpperCase();
        const hit = snapshot.entries.find((entry) => new RegExp(`\\b${entry.baseAsset}\\b`).test(upper));
        if (hit) symbol = hit.symbol;
      } catch {
        // Fall through to clarify.
      }
    }
    if (symbol) {
      const pack = await this.deps.factPack.build(symbol);
      const results = [
        evaluatePlan({ pack, side: 1, horizonHours: hours, equity: this.deps.equity ?? 4855, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets }),
        evaluatePlan({ pack, side: -1, horizonHours: hours, equity: this.deps.equity ?? 4855, relaxed: config.relaxedTrades, relaxedMinGates: config.relaxedMinGates, disabledBuckets: config.disabledBuckets })
      ];
      const chosen = results.find((result) => result.valid) ?? [...results].sort((a, b) => b.corePass - a.corePass)[0]!;
      const soft = chosen.softFails.map((gate) => `${gate.id}: ${gate.reason ?? 'fail'}`);
      return {
        ok: chosen.valid,
        code: chosen.valid ? undefined : 'NO_TRADE',
        reply: `${symbol} ${hours}h: tier ${chosen.tier}${soft.length ? ` | softFails ${soft.join(', ')}` : ''}\n${planLine(chosen)}`,
        data: {
          symbol, hours, tier: chosen.tier, softFails: chosen.softFails, gates: chosen.gates, plan: chosen.plan,
          observation: observationOf(pack),
          citations: ['price.last', 'structure.ema20_4h', 'flow.taker3', 'context.market.btcChg1h', 'context.newsStatus', 'context.session.session']
        }
      };
    }
    if (/(vị thế|vi the|lời lỗ|loi lo|pnl|risk)/i.test(message)) {
      const [status, risk] = await Promise.all([this.status(), this.risk()]);
      return { ok: status.ok && risk.ok, reply: `${status.reply}\n${risk.reply}`, data: { status: status.data, risk: risk.data } };
    }
    return { ok: false, code: 'CLARIFY', reply: 'Bạn muốn hỏi symbol nào, horizon bao nhiêu giờ, hay quét toàn universe?' };
  }

  knowledge(question: string): CommandResult {
    const result = answerKnowledge(question);
    return { ok: true, reply: result.answer, data: { citations: result.citations } };
  }

  async external(question: string): Promise<CommandResult> {
    const result = await searchExternal(question, {
      provider: config.search.provider,
      url: config.search.url,
      apiKey: config.search.apiKey
    });
    return {
      ok: result.ok,
      code: result.code,
      reply: result.answer,
      data: { citations: result.citations, items: result.items }
    };
  }

  help(): CommandResult {
    return {
      ok: true,
      reply: [
        'ASK: hỏi kiến thức, dữ liệu, tin tức; không đặt lệnh.',
        'EXECUTE: /plan, /enter, /close (qua draft + confirm), /status, /risk.',
        '/scout --hours=12 --class=both --top=5 — xếp hạng kèo, không tạo planId.'
      ].join('\n')
    };
  }
}
