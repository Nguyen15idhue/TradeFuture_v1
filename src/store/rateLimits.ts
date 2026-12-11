import { pool } from '../db.js';
import type { EnvName } from '../config.js';

/** Last known 418 ban for an environment (host), persisted across restarts. */
export async function loadRateBan(env: EnvName): Promise<number> {
  try {
    const [rows] = await pool.query(
      'SELECT banned_until AS bannedUntil FROM rate_limits WHERE env = ? AND name = ? LIMIT 1',
      [env, 'binance']
    );
    const row = (rows as Array<{ bannedUntil?: unknown }>)[0];
    const until = Number(row?.bannedUntil ?? 0);
    return Number.isFinite(until) ? until : 0;
  } catch {
    return 0;
  }
}

export async function saveRateBan(env: EnvName, until: number): Promise<void> {
  try {
    await pool.execute(
      `INSERT INTO rate_limits (env, name, banned_until, updated_at) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE banned_until = VALUES(banned_until), updated_at = VALUES(updated_at)`,
      [env, 'binance', until, Date.now()]
    );
  } catch {
    // Best effort: an unreachable DB must not block the limiter.
  }
}
