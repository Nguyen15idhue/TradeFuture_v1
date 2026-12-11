import type { FactPack } from '../factpack.js';
import type { PlanResult } from '../rules/plan.js';
import { buildAnalystPrompt, buildCriticPrompt } from './prompts.js';
import { runAnalyst, runCritic } from './router.js';
import { checkNumeric, type NumericCheck } from './numeric.js';
import { decide, type AiDecision } from './decision.js';
import { aiMetrics, type AiMetrics, type AiMetricsSummary } from './metrics.js';
import { modelFor, type AiProvider } from './provider.js';
import { audit } from '../audit.js';
import { vetoMemo, type AnalystMemo, type CriticMemo } from './schema.js';

export interface AiReviewInput {
  pack: FactPack;
  planResult: PlanResult;
  analystProvider: AiProvider;
  criticProvider: AiProvider;
  analystModel?: string;
  criticModel?: string;
  timeoutMs?: number;
  metrics?: AiMetrics;
  persistAudit?: boolean;
}

export interface AiReviewResult {
  decision: AiDecision;
  analyst?: AnalystMemo;
  critic?: CriticMemo;
  numeric?: NumericCheck;
  error?: string;
  metrics: AiMetricsSummary;
}

export async function runAiReview(input: AiReviewInput): Promise<AiReviewResult> {
  const metrics = input.metrics ?? aiMetrics;
  const timeoutMs = input.timeoutMs ?? 20_000;

  if (!input.planResult.valid || !input.planResult.plan || input.planResult.tier === 'NO_TRADE') {
    return {
      decision: { verdict: 'NO_TRADE', reasons: ['plan không hợp lệ', ...input.planResult.reasons.slice(0, 4)], requiresConfirm: false },
      metrics: metrics.summary()
    };
  }

  try {
    const analystPrompt = buildAnalystPrompt(input.pack, input.planResult);
    let analyst = await runAnalyst(analystPrompt.system, analystPrompt.user, {
      provider: input.analystProvider,
      model: input.analystModel ?? modelFor('analyst'),
      timeoutMs,
      metrics
    });
    let numeric = checkNumeric(analyst, input.pack, input.planResult.plan);

    // One repair pass: the schema is fixed, so numeric/citation failures are
    // almost always the memo quoting numbers the pack does not contain. Retry
    // with an explicit "no digits in prose" instruction instead of weakening
    // the check that prevents invented market data.
    if (!numeric.ok) {
      const repair = `${analystPrompt.system}\n\nLỖI LẦN TRƯỚC: ${[...numeric.numericIssues, ...numeric.citationIssues].slice(0, 4).join('; ')}.\nViết lại memo: trong thesis/whyNow/whyNotWait/risks/invalidation KHÔNG có bất kỳ chữ số nào; citations chỉ dùng price.*, structure.*, flow.*, context.*, plan.* có thật.`;
      try {
        const retried = await runAnalyst(repair, analystPrompt.user, {
          provider: input.analystProvider,
          model: input.analystModel ?? modelFor('analyst'),
          timeoutMs,
          metrics
        });
        const retriedNumeric = checkNumeric(retried, input.pack, input.planResult.plan);
        if (retriedNumeric.ok || retriedNumeric.numericIssues.length < numeric.numericIssues.length) {
          analyst = retried;
          numeric = retriedNumeric;
        }
      } catch {
        // Keep the first memo; the check below fails safe.
      }
    }

    if (!numeric.ok) {
      const decision = decide({ planResult: input.planResult, analyst, critic: { verdict: 'VETO', counter: ['numeric fail', 'citation fail', 'không đủ tin cậy'], gateConflicts: [], numericIssues: numeric.numericIssues, notes: 'numeric check' }, numeric });
      const result: AiReviewResult = { decision, analyst, numeric, metrics: metrics.summary() };
      if (input.persistAudit !== false) {
        await audit('ai_review', { symbol: input.pack.symbol, verdict: decision.verdict, numericIssues: numeric.numericIssues.length, citationIssues: numeric.citationIssues.length });
      }
      return result;
    }

    // No point paying for a critic when confidence already fails the hard floor.
    if (analyst.confidence < 50) {
      const decision = decide({
        planResult: input.planResult, analyst, numeric,
        critic: vetoMemo(`confidence ${analyst.confidence} < 50`)
      });
      const result: AiReviewResult = { decision, analyst, numeric, metrics: metrics.summary() };
      if (input.persistAudit !== false) {
        await audit('ai_review', { symbol: input.pack.symbol, verdict: decision.verdict, confidence: analyst.confidence, skippedCritic: true });
      }
      return result;
    }

    const criticPrompt = buildCriticPrompt(input.pack, input.planResult, analyst);
    const critic = await runCritic(criticPrompt.system, criticPrompt.user, {
      provider: input.criticProvider,
      model: input.criticModel ?? modelFor('critic'),
      timeoutMs,
      metrics
    });

    const decision = decide({ planResult: input.planResult, analyst, critic, numeric, pack: input.pack });
    const result: AiReviewResult = { decision, analyst, critic, numeric, metrics: metrics.summary() };
    if (input.persistAudit !== false) {
      await audit('ai_review', {
        symbol: input.pack.symbol,
        verdict: decision.verdict,
        confidence: analyst.confidence,
        critic: critic.verdict,
        reasons: decision.reasons.slice(0, 6)
      });
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'AI error';
    const result: AiReviewResult = {
      decision: { verdict: 'NO_TRADE', reasons: ['AI unavailable/invalid', message], requiresConfirm: false },
      error: message,
      metrics: metrics.summary()
    };
    if (input.persistAudit !== false) {
      await audit('ai_review_failed', { symbol: input.pack.symbol, error: message });
    }
    return result;
  }
}
