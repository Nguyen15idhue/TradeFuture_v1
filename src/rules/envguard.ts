import type { EnvName } from '../config.js';
import type { SymbolPresence, UniverseEntry } from '../universe.js';

export type EnvGuardCode = 'SYMBOL_NOT_TRADEABLE' | 'FILTER_STALE' | 'UNCALIBRATED';

/** Keep in sync with config.metadataTtlMs (15 minutes). */
export const FILTER_TTL_MS = 15 * 60_000;

export interface EnvGuardInput {
  symbol: string;
  execEnv: EnvName;
  dataEnv: EnvName;
  execEntries: UniverseEntry[];
  dataEntries?: UniverseEntry[];
  presence?: Record<string, SymbolPresence>;
  filtersAt?: number;
  now?: number;
}

export interface EnvGuardResult {
  code: EnvGuardCode | null;
  calibrated: boolean;
  probeOnly: boolean;
  suggestion: string | null;
  reasons: string[];
}

function suggest(execEntries: UniverseEntry[], symbol: string): string | null {
  const target = execEntries.find((entry) => entry.symbol === symbol);
  const sameBase = execEntries.filter((entry) => entry.symbol !== symbol && entry.baseAsset === target?.baseAsset);
  return sameBase.find((entry) => entry.contractType === target?.contractType)?.symbol ?? sameBase[0]?.symbol ?? null;
}

/**
 * Block plans/orders on symbols that are not tradeable in EXEC_ENV, have stale
 * filters, or have no calibrated history in DATA_ENV (probe only in that case).
 */
export function checkEnvGuard(input: EnvGuardInput): EnvGuardResult {
  const now = input.now ?? Date.now();
  const suggestion = suggest(input.execEntries, input.symbol);
  const execEntry = input.execEntries.find((entry) => entry.symbol === input.symbol && entry.status === 'TRADING');
  if (!execEntry) {
    return {
      code: 'SYMBOL_NOT_TRADEABLE', calibrated: false, probeOnly: false, suggestion,
      reasons: [`${input.symbol} không Tradeable ở ${input.execEnv}${suggestion ? `; gợi ý: ${suggestion}` : ''}`]
    };
  }
  if (input.filtersAt !== undefined && now - input.filtersAt > FILTER_TTL_MS) {
    return {
      code: 'FILTER_STALE', calibrated: false, probeOnly: false, suggestion,
      reasons: [`filter ${input.symbol} cũ hơn ${FILTER_TTL_MS / 60_000} phút`]
    };
  }

  const dataEntry = input.dataEntries?.find((entry) => entry.symbol === input.symbol && entry.status === 'TRADING');
  const calibrated = input.presence
    ? input.presence[input.symbol] === 'both'
    : Boolean(input.dataEntries) && Boolean(dataEntry);
  return {
    code: calibrated ? null : 'UNCALIBRATED',
    calibrated,
    probeOnly: !calibrated,
    suggestion,
    reasons: calibrated ? [] : [`${input.symbol} chưa Calibrated ở ${input.dataEnv} → chỉ probe`]
  };
}
