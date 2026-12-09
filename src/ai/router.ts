import { AiError, type AiProvider } from './provider.js';
import { parseJson, validateAnalyst, validateCritic, vetoMemo, type AnalystMemo, type CriticMemo } from './schema.js';
import { aiMetrics, type AiMetrics } from './metrics.js';
import { logger } from '../util/logger.js';

export interface RunOptions {
  provider: AiProvider;
  model: string;
  timeoutMs: number;
  metrics?: AiMetrics;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'ai'): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new AiError('AI_TIMEOUT', `${label} timeout ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const record = (
  metrics: AiMetrics,
  role: 'analyst' | 'critic',
  model: string,
  response: { latencyMs: number; tokensIn: number; tokensOut: number } | null,
  ok: boolean,
  error?: string
): void => {
  metrics.record({
    role,
    model,
    latencyMs: response?.latencyMs ?? 0,
    tokensIn: response?.tokensIn ?? 0,
    tokensOut: response?.tokensOut ?? 0,
    ok,
    error
  });
};

export async function runAnalyst(system: string, user: string, options: RunOptions): Promise<AnalystMemo> {
  const metrics = options.metrics ?? aiMetrics;
  let response: Awaited<ReturnType<AiProvider['complete']>> | null = null;
  try {
    response = await withTimeout(
      options.provider.complete({ system, user, model: options.model, timeoutMs: options.timeoutMs }),
      options.timeoutMs,
      'analyst'
    );
    const parsed = parseJson(response.text);
    const validation = validateAnalyst(parsed);
    if (!validation.ok || !validation.value) {
      record(metrics, 'analyst', options.model, response, false, 'INVALID_ANALYST_SCHEMA');
      throw new AiError('INVALID_ANALYST_SCHEMA', validation.errors.join('; '));
    }
    record(metrics, 'analyst', options.model, response, true);
    logger.info('ai_call', {
      role: 'analyst',
      model: options.model,
      latencyMs: response.latencyMs,
      tokensIn: response.tokensIn,
      tokensOut: response.tokensOut
    });
    return validation.value;
  } catch (error) {
    if (!(error instanceof AiError && error.code === 'INVALID_ANALYST_SCHEMA')) {
      record(metrics, 'analyst', options.model, response, false, error instanceof Error ? error.message : 'AI_ERROR');
      logger.warn('ai_call_failed', { role: 'analyst', model: options.model, error });
    }
    throw error;
  }
}

/** A critic failure must never approve a trade: return a VETO memo instead. */
export async function runCritic(system: string, user: string, options: RunOptions): Promise<CriticMemo> {
  const metrics = options.metrics ?? aiMetrics;
  let response: Awaited<ReturnType<AiProvider['complete']>> | null = null;
  try {
    response = await withTimeout(
      options.provider.complete({ system, user, model: options.model, timeoutMs: options.timeoutMs }),
      options.timeoutMs,
      'critic'
    );
    const parsed = parseJson(response.text);
    const validation = validateCritic(parsed);
    if (!validation.ok || !validation.value) {
      record(metrics, 'critic', options.model, response, false, 'INVALID_CRITIC_SCHEMA');
      return vetoMemo(`critic schema invalid: ${validation.errors.join('; ')}`);
    }
    record(metrics, 'critic', options.model, response, true);
    logger.info('ai_call', {
      role: 'critic',
      model: options.model,
      latencyMs: response.latencyMs,
      tokensIn: response.tokensIn,
      tokensOut: response.tokensOut
    });
    return validation.value;
  } catch (error) {
    record(metrics, 'critic', options.model, response, false, error instanceof Error ? error.message : 'AI_ERROR');
    logger.warn('ai_call_failed', { role: 'critic', model: options.model, error });
    return vetoMemo(`critic error: ${error instanceof Error ? error.message : 'unknown'}`);
  }
}
