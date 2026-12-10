import type { PlanResult } from '../rules/plan.js';
import type { FactPack } from '../factpack.js';
import { gateClass } from '../rules/gates.js';
import type { AnalystMemo, CriticMemo } from './schema.js';
import type { NumericCheck } from './numeric.js';
import { findForbiddenExitAdvice } from './constraints.js';
import { checkObservations } from './observations.js';

export type AiVerdict = 'ENTER' | 'WAIT' | 'NO_TRADE';

export interface AiDecision {
  verdict: AiVerdict;
  reasons: string[];
  requiresConfirm: boolean;
}

export interface DecisionInput {
  planResult: PlanResult;
  analyst: AnalystMemo;
  critic: CriticMemo;
  numeric: NumericCheck;
  /** B-04: when present, the memo must cover INSTRUMENT/MARKET/EXTERNAL. */
  pack?: FactPack;
}

export function decide(input: DecisionInput): AiDecision {
  const { planResult, analyst, critic, numeric } = input;
  const plan = planResult.plan;

  if (!planResult.valid || !plan) {
    return { verdict: 'NO_TRADE', reasons: ['plan không hợp lệ', ...planResult.reasons.slice(0, 4)], requiresConfirm: false };
  }

  const hardFailed = planResult.gates.filter((gate) => !gate.pass && gateClass(gate.id) !== 'soft');
  if (hardFailed.length > 0) {
    return {
      verdict: 'NO_TRADE',
      reasons: ['hard gate fail', ...hardFailed.map((gate) => `${gate.id}: ${gate.reason ?? 'fail'}`)].slice(0, 6),
      requiresConfirm: false
    };
  }

  if (analyst.symbol !== plan.symbol) {
    return { verdict: 'NO_TRADE', reasons: [`analyst symbol ${analyst.symbol} ≠ plan ${plan.symbol}`], requiresConfirm: false };
  }
  const expectedSide = plan.side === 1 ? 'LONG' : 'SHORT';
  if (analyst.side !== expectedSide) {
    return { verdict: 'NO_TRADE', reasons: [`analyst side ${analyst.side} ≠ plan ${expectedSide}`], requiresConfirm: false };
  }
  if (analyst.horizon !== plan.bucket) {
    return { verdict: 'NO_TRADE', reasons: [`analyst horizon ${analyst.horizon} ≠ plan ${plan.bucket}`], requiresConfirm: false };
  }

  // P-06: entry memos may not smuggle in early-exit advice.
  const forbiddenExit = findForbiddenExitAdvice([
    analyst.thesis, analyst.whyNow, analyst.whyNotWait, ...analyst.risks, analyst.invalidation,
    ...critic.counter, critic.notes
  ]);
  if (forbiddenExit.length > 0) {
    return { verdict: 'NO_TRADE', reasons: ['lời khuyên thoát không hợp lệ', ...forbiddenExit].slice(0, 6), requiresConfirm: false };
  }

  if (!numeric.ok) {
    return {
      verdict: 'NO_TRADE',
      reasons: ['numeric/citation check fail', ...numeric.numericIssues.slice(0, 3), ...numeric.citationIssues.slice(0, 3)],
      requiresConfirm: false
    };
  }

  if (input.pack) {
    const observation = checkObservations(analyst, input.pack);
    if (!observation.ok) {
      return { verdict: 'NO_TRADE', reasons: ['observation check fail', ...observation.issues].slice(0, 6), requiresConfirm: false };
    }
  }

  // A PASS that still lists conflicts/numeric issues is not a clean pass: fail safe.
  if (critic.verdict !== 'PASS' || critic.gateConflicts.length > 0 || critic.numericIssues.length > 0) {
    return {
      verdict: 'NO_TRADE',
      reasons: [
        ...(critic.verdict !== 'PASS' ? ['critic VETO'] : ['critic PASS có conflicts/issues']),
        ...critic.gateConflicts.slice(0, 3),
        ...critic.numericIssues.slice(0, 3),
        ...critic.counter.slice(0, 3)
      ].slice(0, 6),
      requiresConfirm: false
    };
  }

  if (analyst.confidence < 50) {
    return { verdict: 'NO_TRADE', reasons: [`confidence ${analyst.confidence} < 50`], requiresConfirm: false };
  }
  // H-04: MICRO needs ≥80 and is rejected below it; FULL/PROBE may WAIT at 50–69.
  if (planResult.tier === 'MICRO' && analyst.confidence < 80) {
    return { verdict: 'NO_TRADE', reasons: [`confidence ${analyst.confidence} < 80 (MICRO)`], requiresConfirm: false };
  }
  if (analyst.confidence < 70) {
    return { verdict: 'WAIT', reasons: [`confidence ${analyst.confidence} < 70`], requiresConfirm: false };
  }

  return {
    verdict: 'ENTER',
    reasons: [`tier ${planResult.tier}`, `softFails ${planResult.softFails.length}`, `confidence ${analyst.confidence}`, 'critic PASS'],
    requiresConfirm: true
  };
}
