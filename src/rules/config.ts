import { createHash } from 'node:crypto';
import raw from './rules.v2.json' with { type: 'json' };

export type AssetClass = 'crypto' | 'tradfi';
export type HorizonBucket = '2h' | '1-4h' | '4-8h' | '8-24h' | '24-48h';
export type ReachKey = '2h' | '4h' | '8h' | '12h' | '24h' | '48h';
export type Side = 1 | -1;

export interface ReachRow {
  p50: number;
  p75: number;
  p90: number;
  tp1Max: number;
  tp2Max: number;
}

export interface RulesConfig {
  version: string;
  fees: Record<AssetClass, number>;
  slip: Record<AssetClass, number>;
  costGate: Record<AssetClass, number>;
  flow: { minBuy: number; maxBuy: number };
  vol: { minPct: number; maxPct: number };
  corr: { thresholdPct: number };
  sessions: { cryptoStartHour: number; cryptoEndHour: number };
  risk: {
    minPct: number;
    maxPct: number;
    maxPortfolioPct: number;
    maxPositions: number;
    notionalCapPct: number;
    marginCapPct: number;
    leverage: number;
    consecutiveLossMultiplier: number;
    drawdownHalfPct: number;
    drawdownStopPct: number;
  };
  rr: Record<HorizonBucket, [number, number]>;
  reach: Record<AssetClass, Record<ReachKey, ReachRow>>;
  rulesets: Record<AssetClass, Record<Exclude<HorizonBucket, '2h'>, string[]>>;
  playbooks: {
    bounce: {
      enabled: boolean;
      riskCapPct: number;
      costGate: number;
      slAtr: number;
      tp1Ratio: number;
      fundingNeutralAbs: number;
      fundingCrowdedAbs: number;
    };
  };
  probe2h: { riskPct: number; maxPerDay: number };
  scenarios: {
    lowVolAtrPct: number;
    highVolAtrPct: number;
    maxSpreadPct: number;
    blockSpreadPct: number;
    minDepthUsd: number;
    fundingBlockMinutes: number;
  };
}

export const RULES = raw as unknown as RulesConfig;
/** Stable fingerprint of the rule set for journal/reproduction. */
export const RULES_HASH = createHash('sha256').update(JSON.stringify(raw)).digest('hex');

export function bucketFor(hours: number): HorizonBucket {
  if (hours <= 2) return '2h';
  if (hours <= 4) return '1-4h';
  if (hours <= 8) return '4-8h';
  if (hours <= 24) return '8-24h';
  return '24-48h';
}

export function horizonHours(bucket: HorizonBucket): number {
  return { '2h': 2, '1-4h': 4, '4-8h': 8, '8-24h': 24, '24-48h': 48 }[bucket];
}

export function reachKey(bucket: HorizonBucket): ReachKey {
  const map: Record<HorizonBucket, ReachKey> = {
    '2h': '2h', '1-4h': '4h', '4-8h': '8h', '8-24h': '24h', '24-48h': '48h'
  };
  return map[bucket];
}

/** H-01: pick the measured row for the actual hold, not the coarse bucket. */
export function reachKeyForHours(hours: number): ReachKey {
  if (hours <= 2) return '2h';
  if (hours <= 4) return '4h';
  if (hours <= 8) return '8h';
  if (hours <= 12) return '12h';
  if (hours <= 24) return '24h';
  return '48h';
}

export function reachFor(assetClass: AssetClass, bucket: HorizonBucket, hours?: number): ReachRow {
  return RULES.reach[assetClass][hours !== undefined ? reachKeyForHours(hours) : reachKey(bucket)];
}

export function rulesetFor(assetClass: AssetClass, bucket: HorizonBucket): string[] {
  if (bucket === '2h') return ['trend4', 'flow3', 'cost', 'sess'];
  return RULES.rulesets[assetClass][bucket];
}
