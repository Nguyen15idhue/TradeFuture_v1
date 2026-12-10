import type { BinanceClient, FundingRow, LsRow, OiRow, PremiumIndex } from '../binance.js';

export interface FundingSnapshot {
  symbol: string;
  fundingRate: number;
  markPrice: number;
  nextFundingTime: number;
  ts: number;
}

export interface OiSnapshot {
  symbol: string;
  ts: number;
  openInterest: number;
  openInterestUsd: number;
}

export interface LsSnapshot {
  symbol: string;
  ts: number;
  longAccount: number;
  shortAccount: number;
  ratio: number;
}

export interface DerivativesSnapshot {
  symbol: string;
  funding: FundingSnapshot | null;
  oi: OiSnapshot | null;
  ls: LsSnapshot | null;
  topLs: LsSnapshot | null;
  oiDelta: { abs: number; pct: number } | null;
  /** P-05: informational funding bias; the bounce gate uses the raw rate. */
  fundingBias?: 'neutral' | 'shortCrowded' | 'longCrowded';
}

export function fundingBias(rate: number): 'neutral' | 'shortCrowded' | 'longCrowded' {
  if (rate < 0) return 'shortCrowded';
  if (rate > 0.0003) return 'longCrowded';
  return 'neutral';
}

export function normalizeFunding(raw: PremiumIndex): FundingSnapshot {
  return {
    symbol: raw.symbol,
    fundingRate: Number(raw.lastFundingRate),
    markPrice: Number(raw.markPrice),
    nextFundingTime: Number(raw.nextFundingTime),
    ts: Number(raw.time)
  };
}

export function normalizeOi(raw: OiRow): OiSnapshot {
  return {
    symbol: raw.symbol,
    ts: Number(raw.timestamp),
    openInterest: Number(raw.sumOpenInterest),
    openInterestUsd: Number(raw.sumOpenInterestValue)
  };
}

export function normalizeLs(raw: LsRow): LsSnapshot {
  return {
    symbol: raw.symbol,
    ts: Number(raw.timestamp),
    longAccount: Number(raw.longAccount),
    shortAccount: Number(raw.shortAccount),
    ratio: Number(raw.longShortRatio)
  };
}

export function oiDelta(series: OiSnapshot[]): { abs: number; pct: number } {
  if (series.length < 2) return { abs: 0, pct: 0 };
  const first = series[0];
  const last = series[series.length - 1];
  if (!first || !last) return { abs: 0, pct: 0 };
  const abs = last.openInterest - first.openInterest;
  return { abs, pct: first.openInterest > 0 ? (abs / first.openInterest) * 100 : 0 };
}

const pick = <T>(value: T | T[]): T | null => (Array.isArray(value) ? value[0] ?? null : value);

export async function collectDerivatives(client: BinanceClient, symbol: string): Promise<DerivativesSnapshot> {
  const [premium, oiRows, lsRows, topRows] = await Promise.all([
    client.getPremiumIndex(symbol),
    client.getOpenInterestHist(symbol, '5m', 30).catch(() => []),
    client.getLongShortRatio(symbol, '5m', 30).catch(() => []),
    client.getTopTraderRatio(symbol, '5m', 30).catch(() => [])
  ]);

  const premiumRow = pick(premium);
  const oi = (oiRows as OiRow[]).map(normalizeOi);
  const ls = (lsRows as LsRow[]).map(normalizeLs);
  const top = (topRows as LsRow[]).map(normalizeLs);

  return {
    symbol,
    funding: premiumRow ? normalizeFunding(premiumRow) : null,
    oi: oi.at(-1) ?? null,
    ls: ls.at(-1) ?? null,
    topLs: top.at(-1) ?? null,
    oiDelta: oi.length >= 2 ? oiDelta(oi) : null,
    fundingBias: premiumRow ? fundingBias(Number(premiumRow.lastFundingRate)) : 'neutral'
  };
}

export type { FundingRow };
