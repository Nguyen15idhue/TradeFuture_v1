import { pool, closeDb } from '../src/db.js';
import { config } from '../src/config.js';

const [rows] = await pool.query(
  `SELECT id, symbol, side, horizon, status, entry, created_at AS createdAt, payload
   FROM plans WHERE env = ? ORDER BY created_at DESC LIMIT 20`,
  [config.execEnv]
);
for (const row of rows) {
  let payload = {};
  try {
    payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload ?? {};
  } catch { /* ignore */ }
  console.log(JSON.stringify({
    id: row.id,
    symbol: row.symbol,
    side: row.side,
    horizon: row.horizon,
    status: row.status,
    entry: row.entry,
    createdAt: row.createdAt,
    enteredAt: payload.enteredAt ?? null,
    entryPrice: payload.entryPrice ?? null,
    result: payload.result ?? null
  }));
}
await closeDb();
