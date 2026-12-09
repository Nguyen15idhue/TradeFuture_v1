export interface QualityInput {
  symbol: string;
  priceTs: number;
  now?: number;
  freshnessMs?: number;
  hasDepth: boolean;
  depthTs?: number;
  hasFunding: boolean;
  fundingTs?: number;
  hasOi: boolean;
  oiTs?: number;
  serverSkewMs?: number;
}

export interface QualityResult {
  ok: boolean;
  flags: string[];
  reasons: string[];
}

export interface GapAlert {
  kind: 'data_gap';
  severity: 'warn';
  symbol: string;
  message: string;
  from: number;
  to: number;
}

/** Turn detected candle gaps into alert payloads (delivery is wired in P6). */
export function gapAlerts(symbol: string, gaps: Array<{ from: number; to: number }>): GapAlert[] {
  return gaps.map((gap) => ({
    kind: 'data_gap',
    severity: 'warn',
    symbol,
    message: `${symbol} thiếu nến ${new Date(gap.from).toISOString()} → ${new Date(gap.to).toISOString()}`,
    from: gap.from,
    to: gap.to
  }));
}

const MAX_SKEW_MS = 2_000;

export function checkQuality(input: QualityInput): QualityResult {
  const now = input.now ?? Date.now();
  const freshness = input.freshnessMs ?? 60_000;
  const flags: string[] = [];
  const reasons: string[] = [];

  /** A source that claims to be present but has no usable timestamp is not tradeable. */
  const checkTs = (name: string, label: string, present: boolean, ts?: number): void => {
    if (!present) {
      flags.push(`missing_${name}`);
      reasons.push(`thiếu ${label}`);
      return;
    }
    if (ts === undefined || !Number.isFinite(ts)) {
      flags.push(`missing_${name}_ts`);
      reasons.push(`${label} thiếu timestamp`);
      return;
    }
    const age = now - ts;
    if (age > freshness) {
      flags.push(`stale_${name}`);
      reasons.push(`${label} cũ hơn ngưỡng freshness`);
    } else if (age < -MAX_SKEW_MS) {
      flags.push(`future_${name}`);
      reasons.push(`${label} có timestamp trong tương lai >2s`);
    }
  };

  checkTs('price', 'giá', true, input.priceTs);
  checkTs('depth', 'order book', input.hasDepth, input.depthTs);
  checkTs('funding', 'funding', input.hasFunding, input.fundingTs);
  checkTs('oi', 'open interest', input.hasOi, input.oiTs);

  if (input.serverSkewMs !== undefined && Math.abs(input.serverSkewMs) > MAX_SKEW_MS) {
    flags.push('clock_skew');
    reasons.push('lệch đồng hồ với server >2s');
  }

  return { ok: flags.length === 0, flags, reasons };
}
