import { pool } from '../db.js';
import type { FactPack } from '../factpack.js';

export async function saveFactPack(pack: FactPack): Promise<void> {
  await pool.execute(
    'INSERT INTO fact_packs (env, symbol, ts, hash, valid, payload) VALUES (?, ?, ?, ?, ?, ?)',
    [pack.dataEnv, pack.symbol, pack.ts, pack.hash, pack.valid ? 1 : 0, JSON.stringify(pack)]
  );
}
