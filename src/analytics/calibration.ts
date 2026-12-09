import { computeMetrics, type Metrics, type TradeRecord } from './metrics.js';

export type VolBucket = 'low' | 'normal' | 'high';

export interface CalibrationCell {
  class: string;
  playbook: string;
  horizon: string;
  volBucket: VolBucket;
  n: number;
  metrics: Metrics;
  disabled: boolean;
  reason?: string;
}

export interface CalibrationResult {
  cells: CalibrationCell[];
  alerts: string[];
}

export function volBucket(atrPct: number): VolBucket {
  if (!(atrPct > 0)) return 'normal';
  if (atrPct < 0.8) return 'low';
  if (atrPct > 2.0) return 'high';
  return 'normal';
}

const keyOf = (trade: TradeRecord): string =>
  `${trade.class}|${trade.playbook}|${trade.horizon}|${volBucket(trade.atrPct)}`;

export function calibrate(
  trades: TradeRecord[],
  options: { minTrades?: number; minTp1Hit?: number } = {}
): CalibrationResult {
  const minTrades = options.minTrades ?? 30;
  const minTp1Hit = options.minTp1Hit ?? 0.3;
  const groups = new Map<string, TradeRecord[]>();

  for (const trade of trades) {
    const key = keyOf(trade);
    const list = groups.get(key) ?? [];
    list.push(trade);
    groups.set(key, list);
  }

  const cells: CalibrationCell[] = [];
  const alerts: string[] = [];
  for (const [key, list] of groups) {
    const [assetClass, playbook, horizon, bucket] = key.split('|');
    const metrics = computeMetrics(list);
    const disabled = metrics.n >= minTrades && metrics.tp1HitRate < minTp1Hit;
    const cell: CalibrationCell = {
      class: assetClass ?? 'crypto',
      playbook: playbook ?? 'UNKNOWN',
      horizon: horizon ?? 'UNKNOWN',
      volBucket: (bucket as VolBucket) ?? 'normal',
      n: metrics.n,
      metrics,
      disabled,
      reason: disabled ? `TP1 hit ${(metrics.tp1HitRate * 100).toFixed(1)}% < ${minTp1Hit * 100}% trên ${metrics.n} lệnh` : undefined
    };
    cells.push(cell);
    if (disabled) alerts.push(`${key}: tắt playbook (${cell.reason})`);
  }

  return { cells: cells.sort((a, b) => b.n - a.n), alerts };
}
