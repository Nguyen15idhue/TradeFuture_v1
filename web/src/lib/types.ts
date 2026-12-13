import type { ScanView } from './stream';

export type PageId =
  | 'overview'
  | 'scan'
  | 'symbol'
  | 'ticket'
  | 'positions'
  | 'reports'
  | 'logs'
  | 'ops'
  | 'settings'
  | 'copilot';


export interface HealthResponse {
  ok: boolean;
  db: string;
  env: string;
  dataEnv: 'demo' | 'prod';
  execEnv: 'demo' | 'prod';
  ts: number;
}

export interface UniverseCounts {
  crypto: number;
  tradfi: number;
  total: number;
}

export interface UniverseResponse {
  at: number;
  dataEnv: string;
  execEnv: string;
  data: { counts: UniverseCounts; at: number; asOf?: number; stale: boolean };
  exec: { counts: UniverseCounts; at: number; asOf?: number; stale: boolean };
  diff: {
    missingInExec: string[];
    missingInData: string[];
    filterChanged: string[];
    contractTypeChanged: string[];
  };
}

export interface ScanRow {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'NONE';
  pass: number;
  fails: string[];
  hours: number;
  gates: string[];
  trend4: number;
  trend1: number;
  flow3: number | null;
  stopPct: number | null;
  atrPct: number | null;
  price: number;
  class: 'crypto' | 'tradfi';
  feeR: number | null;
  qv24h: number;
  changePct: number;
}

export interface ScanResponse {
  ok: boolean;
  reply: string;
  data?: {
    asOf?: number | null;
    stale?: boolean;
    hours?: number;
    gateCount?: number;
    gates?: string[];
    universe?: UniverseCounts;
    scanned: number;
    limit?: number;
    total?: number;
    rows: ScanRow[];
    running?: boolean;
    progress?: ScanView;
    error?: string | null;
    scanEnv?: string;
    minQuoteVolume?: number;
    note?: string | null;
  };
}

export interface RiskResponse {
  ok: boolean;
  reply: string;
  data?: {
    asOf?: number;
    stale?: boolean;
    usedRiskPct: number;
    remainingRiskPct: number;
    positions: number;
    equity: number;
    plans: Array<{ id: string; symbol: string; side: 1 | -1; riskPct: number; status: string }>;
  };
}

export interface PositionRow {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  leverage: string;
  marginType: string;
  liquidationPrice: string;
}

export interface AlgoRow {
  algoId: number;
  symbol: string;
  orderType: string;
  triggerPrice: string;
  quantity: string;
  algoStatus: string;
  clientAlgoId?: string;
}

export interface StoredPlanView {
  id: string;
  status: string;
  enteredAt?: number;
  entryPrice?: number;
  aiVerdict?: string;
  plan: {
    symbol: string;
    side: 1 | -1;
    bucket: string;
    entry: number;
    sl: number;
    tp1: number;
    tp2: number;
    qty: number;
    riskPct: number;
    timeStop: number;
    expiresAt: number;
    ruleset: string[];
    tier?: string;
    horizonHours?: number;
  };
}

export interface StatusResponse {
  ok: boolean;
  code?: string;
  reply: string;
  data?: { asOf?: number; stale?: boolean; positions: PositionRow[]; algos: AlgoRow[]; plans: StoredPlanView[] };
}

export interface OpenOrderRow {
  orderId: number;
  symbol: string;
  side: string;
  type: string;
  price: number;
  origQty: number;
  executedQty: number;
  status: string;
  time: number;
  reduceOnly: boolean;
  closePosition: boolean;
}

export interface PendingPlanRow {
  id: string;
  symbol: string;
  side: 1 | -1;
  entry: number;
  qty: number;
  riskPct: number;
  tier?: string;
  horizonHours?: number;
  status: string;
  expiresAt: number;
}

export interface PendingResponse {
  at: number;
  ok: boolean;
  code?: string;
  orders: OpenOrderRow[];
  plans: PendingPlanRow[];
  inactive: PendingPlanRow[];
}

export interface TradeFillView {
  id: number;
  orderId: number;
  side: string;
  price: number;
  qty: number;
  realizedPnl: number;
  commission: number;
  time: number;
}

export interface TradeRow {
  id: number;
  refId?: string;
  symbol: string;
  side: string;
  tier: string;
  reason: string;
  source: string;
  openedAt: number | null;
  closedAt: number;
  holdMs: number | null;
  entry: number;
  exit: number | null;
  qty: number;
  sl: number;
  tp1: number;
  tp2: number;
  riskPct: number;
  r: number;
  pnlUsdt: number | null;
  feesUsdt: number | null;
  fundingUsdt: number | null;
  netPnlUsdt: number | null;
  tp1Hit: boolean;
  /** Audit trail written by recordTradeClosed (older records lack these). */
  slAtClose?: number;
  beMoved?: boolean;
  tp1FillQty?: number;
  netR?: number | null;
  closedBy?: 'algo' | 'manual' | 'unknown';
  fillCount: number;
  entryFillCount: number;
  entryFills: TradeFillView[];
  fills: TradeFillView[];
}

export interface TradesResponse {
  at: number;
  period: ReportPeriod;
  from: number;
  to: number;
  count: number;
  trades: TradeRow[];
}

export type ReportPeriod = 'day' | 'week' | 'month' | '3m' | '6m' | '1y';

export interface ReportMetrics {
  n: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  lossRate: number;
  grossProfit: number;
  grossLoss: number;
  netPnl: number;
  fees: number;
  funding: number;
  profitFactor: number | null;
  roiPct: number;
  avgR: number;
  expectancyR: number;
  sharpe: number;
  mddUsdt: number;
  mddPct: number;
  avgHoldMs: number;
  tp1HitRate: number;
  slRate: number;
  bestTrade: number;
  worstTrade: number;
}

export interface EquityPoint {
  ts: number;
  net: number;
  cum: number;
}

export interface DailyPoint {
  date: string;
  net: number;
  n: number;
  wins: number;
  losses: number;
}

export interface SymbolReport {
  symbol: string;
  n: number;
  net: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface ReasonReport {
  reason: string;
  n: number;
  net: number;
}

export interface ReportResponse {
  at: number;
  period: ReportPeriod;
  from: number;
  to: number;
  equity: number;
  metrics: ReportMetrics;
  equityCurve: EquityPoint[];
  daily: DailyPoint[];
  bySymbol: SymbolReport[];
  byReason: ReasonReport[];
  trades: TradeRow[];
}

export interface LogRow {
  ts: number;
  level: string;
  msg: string;
  fields: Record<string, unknown>;
}

export interface LogsResponse {
  at: number;
  entries: LogRow[];
}

export interface AlertRow {
  id: number;
  ts: number;
  env: string;
  severity: 'info' | 'warn' | 'critical' | string;
  kind: string;
  symbol: string | null;
  message: string;
  payload: Record<string, unknown>;
  ackAt: number | null;
}

export interface AlertsResponse {
  at: number;
  asOf?: number;
  stale?: boolean;
  alerts: AlertRow[];
  error?: string;
}

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  qv: number;
  takerBuyQuote: number;
}

export interface CandlesResponse {
  symbol: string;
  interval: string;
  bars: Bar[];
}

export interface GateResult {
  id: string;
  pass: boolean;
  detail?: string;
  value?: number | null;
}

export interface PlanView {
  symbol: string;
  side: 1 | -1;
  bucket: string;
  ruleset: string[];
  ruleVersion: string;
  assetClass: 'crypto' | 'tradfi';
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
  stopPct: number;
  feeR: number;
  riskPct: number;
  riskUsdt: number;
  notional: number;
  margin: number;
  timeStop: number;
  expiresAt: number;
  probe: boolean;
  /** H-06: funding cost over the hold, in R. */
  fundingCostR?: number;
}

export interface AiDecision {
  verdict: string;
  reasons: string[];
  requiresConfirm: boolean;
}

export interface PlanResponse {
  ok: boolean;
  code?: string;
  reply: string;
  data?: {
    symbol?: string;
    gates?: GateResult[];
    plan?: PlanView | null;
    reasons?: string[];
    ai?: AiDecision;
    aiVerdict?: string;
    planId?: string;
    expiresAt?: number;
  };
}

export interface FactPackView {
  schemaVersion: number;
  dataEnv: string;
  execEnv: string;
  symbol: string;
  class: 'crypto' | 'tradfi';
  ts: number;
  price: { last: number; mark: number | null; bid: number; ask: number; spreadPct: number };
  structure: {
    ema20_1h: number | null;
    ema50_1h: number | null;
    ema200_1h: number | null;
    ema20_4h: number | null;
    ema50_4h: number | null;
    atr1h: number | null;
    atr1hPct: number | null;
    atr4hPct: number | null;
    adx1h: number | null;
    donchian20High: number | null;
    donchian20Low: number | null;
    swing6: { high: number; low: number } | null;
    distEma4hAtr: number | null;
    vwapSession: number | null;
  };
  flow: {
    taker1: number | null;
    taker3: number | null;
    taker15: number | null;
    cvd: number;
    deltaSlope: number;
    absorption: boolean;
    divergence: 'bullish' | 'bearish' | null;
  };
  derivatives: {
    funding: { fundingRate: number; nextFundingTime: number } | null;
    oi: { openInterest: number; openInterestUsd: number } | null;
    oiDelta: { abs: number; pct: number } | null;
  };
  liquidity: { spreadPct?: number; bidUsd?: number; askUsd?: number } | null;
  context: {
    btcChg1h: number;
    btcChg4h: number;
    ethChg1h: number;
    ethChg4h: number;
    beta: number | null;
    session: { session: string; tradFiOpen?: boolean; minutesToClose?: number | null };
    newsRisk: boolean;
  };
  contract: {
    tickSize: number;
    stepSize: number;
    minQty?: number;
    maxQty?: number | null;
    minNotional: number;
    maxLeverage: number | null;
  } | null;
  hash: string;
  valid: boolean;
  missing: string[];
}

export interface Metrics {
  n: number;
  winRate: number;
  avgR: number;
  pf: number;
  maxDD: number;
  tp1HitRate: number;
  slRate: number;
  avgSlippagePct: number;
}

export interface AnalyticsResponse {
  at: number;
  trades: number;
  metrics: Metrics;
  byClass: Array<{ key: string; metrics: Metrics }>;
  byHorizon: Array<{ key: string; metrics: Metrics }>;
  byPlaybook: Array<{ key: string; metrics: Metrics }>;
}

export interface RateLimitStatus {
  weightPerMinute: number;
  maxRequestsPerSecond: number;
  tokens: number;
  queued: number;
  banUntil: number | null;
  pauseUntil: number | null;
  requestsLastSecond: number;
}

export interface StreamFeedStatus {
  enabled: boolean;
  connected: boolean;
  symbols: number;
  quotes: number;
  lastMessageAt: number;
  reconnects: number;
  lastError: string;
}

export interface MonitorResponse {
  at: number;
  killSwitch: { enabled: boolean; reason: string };
  monitor: { running: boolean; lastTickAt: number } | null;
  states?: Array<{
    planId: string;
    symbol: string;
    state: string;
    cooldownUntil: number;
    lastClassification: string | null;
    lastAction: string;
    lastReason: string;
  }>;
  plans: number;
  rate?: { prod: RateLimitStatus; demo: RateLimitStatus };
  stream?: { ws: StreamFeedStatus | null };
}

export interface AiMetricsResponse {
  at: number;
  summary: {
    count: number;
    errors: number;
    fallbackRate: number;
    p50Ms: number;
    p95Ms: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    dailyCostUsd: number;
  };
  overBudget: boolean;
  samples: Array<Record<string, unknown>>;
}
