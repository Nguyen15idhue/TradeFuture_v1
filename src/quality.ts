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

export function checkQuality(input: QualityInput): QualityResult {
  const now = input.now ?? Date.now();
  const freshness = input.freshnessMs ?? 60_000;
  const flags: string[] = [];
  const reasons: string[] = [];

  const stale = (ts: number | undefined): boolean => ts !== undefined && now - ts > freshness;

  if (now - input.priceTs > freshness) {
    flags.push('stale_price');
    reasons.push('giá cũ hơn ngưỡng freshness');
  }
  if (!input.hasDepth) {
    flags.push('missing_depth');
    reasons.push('thiếu order book');
  } else if (stale(input.depthTs)) {
    flags.push('stale_depth');
    reasons.push('order book cũ');
  }
  if (!input.hasFunding) {
    flags.push('missing_funding');
    reasons.push('thiếu funding');
  } else if (stale(input.fundingTs)) {
    flags.push('stale_funding');
    reasons.push('funding cũ');
  }
  if (!input.hasOi) {
    flags.push('missing_oi');
    reasons.push('thiếu open interest');
  } else if (stale(input.oiTs)) {
    flags.push('stale_oi');
    reasons.push('open interest cũ');
  }
  if (input.serverSkewMs !== undefined && Math.abs(input.serverSkewMs) > 2_000) {
    flags.push('clock_skew');
    reasons.push('lệch đồng hồ với server >2s');
  }

  return { ok: flags.length === 0, flags, reasons };
}
