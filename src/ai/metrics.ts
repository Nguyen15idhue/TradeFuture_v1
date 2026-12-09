import type { AiRole } from './provider.js';

export interface AiMetricSample {
  ts: number;
  role: AiRole | 'review';
  model: string;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  ok: boolean;
  error?: string;
  costUsd: number;
}

export interface AiMetricsSummary {
  count: number;
  errors: number;
  fallbackRate: number;
  p50Ms: number;
  p95Ms: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  dailyCostUsd: number;
}

export class AiMetrics {
  private samples: AiMetricSample[] = [];

  constructor(
    private readonly maxSamples = 500,
    private readonly costPer1kUsd = Number(process.env.AI_COST_PER_1K_USD ?? 0.002)
  ) {}

  record(sample: Omit<AiMetricSample, 'ts' | 'costUsd'> & { ts?: number }): AiMetricSample {
    const tokens = sample.tokensIn + sample.tokensOut;
    const row: AiMetricSample = {
      ...sample,
      ts: sample.ts ?? Date.now(),
      costUsd: (tokens / 1000) * this.costPer1kUsd
    };
    this.samples.push(row);
    if (this.samples.length > this.maxSamples) this.samples.splice(0, this.samples.length - this.maxSamples);
    return row;
  }

  snapshot(role?: AiRole | 'review'): AiMetricSample[] {
    return role ? this.samples.filter((sample) => sample.role === role) : [...this.samples];
  }

  percentileMs(role: AiRole | 'review', percentile: number): number {
    const values = this.snapshot(role).map((sample) => sample.latencyMs).sort((a, b) => a - b);
    if (values.length === 0) return 0;
    const index = Math.min(values.length - 1, Math.floor(percentile * (values.length - 1)));
    return values[index]!;
  }

  summary(role?: AiRole | 'review'): AiMetricsSummary {
    const rows = this.snapshot(role);
    const errors = rows.filter((row) => !row.ok).length;
    const latencies = rows.map((row) => row.latencyMs).sort((a, b) => a - b);
    const at = (p: number): number => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(p * (latencies.length - 1)))]! : 0);
    const today = new Date().toISOString().slice(0, 10);
    const dailyCostUsd = rows
      .filter((row) => new Date(row.ts).toISOString().slice(0, 10) === today)
      .reduce((sum, row) => sum + row.costUsd, 0);
    return {
      count: rows.length,
      errors,
      fallbackRate: rows.length ? errors / rows.length : 0,
      p50Ms: at(0.5),
      p95Ms: at(0.95),
      tokensIn: rows.reduce((sum, row) => sum + row.tokensIn, 0),
      tokensOut: rows.reduce((sum, row) => sum + row.tokensOut, 0),
      costUsd: rows.reduce((sum, row) => sum + row.costUsd, 0),
      dailyCostUsd
    };
  }
}

export const aiMetrics = new AiMetrics();
