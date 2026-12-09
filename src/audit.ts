import { pool } from './db.js';
import { logger, redact } from './util/logger.js';

/** Write an audit event to stdout and (best effort) to the audit table. */
export async function audit(event: string, payload: Record<string, unknown> = {}): Promise<void> {
  const ts = Date.now();
  const safe = redact(payload) as Record<string, unknown>;
  logger.info('audit', { event, ...safe });
  try {
    await pool.execute('INSERT INTO audit (ts, event, payload) VALUES (?, ?, ?)', [ts, event, JSON.stringify(safe)]);
  } catch (error) {
    logger.warn('audit_db_failed', { event, error });
  }
}
