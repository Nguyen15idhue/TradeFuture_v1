import { pool } from './db.js';
import type { EnvName } from './config.js';
import type { EnvDiff, UniverseEntry } from './universe.js';

export interface PresenceRow {
  env: string;
  symbol: string;
  contractType: string;
  status: string;
  qv24h: number;
  filtersHash: string;
  firstSeen: number;
  lastSeen: number;
}

export async function upsertPresence(env: EnvName, entries: UniverseEntry[], now = Date.now()): Promise<number> {
  if (entries.length === 0) return 0;
  const values = entries.map((entry) => [
    env,
    entry.symbol,
    entry.contractType,
    entry.status,
    entry.qv24h,
    entry.filtersHash,
    now,
    now
  ]);
  const placeholders = values.map(() => '(?,?,?,?,?,?,?,?)').join(',');
  await pool.query(
    `INSERT INTO symbol_presence (env, symbol, contract_type, status, qv24h, filters_hash, first_seen, last_seen)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE contract_type=VALUES(contract_type), status=VALUES(status),
       qv24h=VALUES(qv24h), filters_hash=VALUES(filters_hash), last_seen=VALUES(last_seen)`,
    values.flat()
  );

  const metaValues = entries.map((entry) => [
    env,
    entry.symbol,
    entry.contractType,
    entry.status,
    entry.baseAsset,
    entry.quoteAsset,
    entry.onboardDate,
    entry.filters.tickSize,
    entry.filters.stepSize,
    entry.filters.minQty,
    entry.filters.minNotional,
    entry.maxLeverage,
    entry.filtersHash,
    now,
    now
  ]);
  const metaPlaceholders = metaValues.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
  await pool.query(
    `INSERT INTO symbols (env, symbol, contract_type, status, base_asset, quote_asset, onboard_date,
       tick_size, step_size, min_qty, min_notional, max_leverage, filters_hash, first_seen, last_seen)
     VALUES ${metaPlaceholders}
     ON DUPLICATE KEY UPDATE contract_type=VALUES(contract_type), status=VALUES(status),
       base_asset=VALUES(base_asset), quote_asset=VALUES(quote_asset), onboard_date=VALUES(onboard_date),
       tick_size=VALUES(tick_size), step_size=VALUES(step_size), min_qty=VALUES(min_qty),
       min_notional=VALUES(min_notional), max_leverage=VALUES(max_leverage),
       filters_hash=VALUES(filters_hash), last_seen=VALUES(last_seen)`,
    metaValues.flat()
  );

  return entries.length;
}

export async function loadPresence(env: EnvName): Promise<PresenceRow[]> {
  const [rows] = await pool.query(
    'SELECT env, symbol, contract_type AS contractType, status, qv24h, filters_hash AS filtersHash, first_seen AS firstSeen, last_seen AS lastSeen FROM symbol_presence WHERE env = ?',
    [env]
  );
  return (rows as Array<Record<string, unknown>>).map((row) => ({
    env: String(row.env),
    symbol: String(row.symbol),
    contractType: String(row.contractType),
    status: String(row.status),
    qv24h: Number(row.qv24h),
    filtersHash: String(row.filtersHash),
    firstSeen: Number(row.firstSeen),
    lastSeen: Number(row.lastSeen)
  }));
}

/**
 * Rows are never deleted, so a plain SELECT keeps symbols that vanished from
 * the latest sync. Keep only the most recent batch before diffing.
 */
export function latestPresenceBatch(rows: PresenceRow[]): PresenceRow[] {
  let latest = -Infinity;
  for (const row of rows) if (row.lastSeen > latest) latest = row.lastSeen;
  if (!Number.isFinite(latest)) return [];
  return rows.filter((row) => row.lastSeen === latest);
}

export function diffPresence(data: PresenceRow[], exec: PresenceRow[]): EnvDiff {
  const dataMap = new Map(data.map((row) => [row.symbol, row]));
  const execMap = new Map(exec.map((row) => [row.symbol, row]));
  const missingInExec: string[] = [];
  const missingInData: string[] = [];
  const filterChanged: string[] = [];
  const contractTypeChanged: string[] = [];

  for (const [symbol, row] of dataMap) {
    const other = execMap.get(symbol);
    if (!other) { missingInExec.push(symbol); continue; }
    if (row.filtersHash !== other.filtersHash) filterChanged.push(symbol);
    if (row.contractType !== other.contractType) contractTypeChanged.push(symbol);
  }
  for (const symbol of execMap.keys()) {
    if (!dataMap.has(symbol)) missingInData.push(symbol);
  }

  return {
    missingInExec: missingInExec.sort(),
    missingInData: missingInData.sort(),
    filterChanged: filterChanged.sort(),
    contractTypeChanged: contractTypeChanged.sort()
  };
}

export async function writeEnvDiffAlerts(env: EnvName, diff: EnvDiff, now = Date.now()): Promise<number> {
  const rows: Array<[string, number, string, string, string, string, string]> = [];
  for (const symbol of diff.missingInExec) {
    rows.push([env, now, 'warn', 'missing_in_exec', symbol, `${symbol} có trong data nhưng không có trong exec`, '{}']);
  }
  for (const symbol of diff.contractTypeChanged) {
    rows.push([env, now, 'critical', 'contract_type_changed', symbol, `${symbol} đổi contractType`, '{}']);
  }
  if (rows.length === 0) return 0;

  // Dedupe: do not re-alert the same kind+symbol within 24h.
  const [existing] = await pool.query(
    `SELECT kind, symbol FROM alerts WHERE env = ? AND ts > ? AND kind IN ('missing_in_exec','contract_type_changed')`,
    [env, now - 86_400_000]
  );
  const seen = new Set((existing as Array<{ kind: string; symbol: string }>).map((row) => `${row.kind}:${row.symbol}`));
  const fresh = rows.filter((row) => !seen.has(`${row[3]}:${row[4]}`));
  if (fresh.length === 0) return 0;

  const placeholders = fresh.map(() => '(?,?,?,?,?,?,?)').join(',');
  await pool.query(
    `INSERT INTO alerts (env, ts, severity, kind, symbol, message, payload) VALUES ${placeholders}`,
    fresh.flat()
  );
  return fresh.length;
}

export async function runEnvDiff(dataEnv: EnvName, execEnv: EnvName): Promise<{ diff: EnvDiff; alerts: number }> {
  const [dataRows, execRows] = await Promise.all([loadPresence(dataEnv), loadPresence(execEnv)]);
  const diff = diffPresence(latestPresenceBatch(dataRows), latestPresenceBatch(execRows));
  const alerts = await writeEnvDiffAlerts(execEnv, diff);
  return { diff, alerts };
}
