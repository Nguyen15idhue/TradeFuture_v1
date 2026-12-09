import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { assertConfig, config } from './config.js';

const ROLLBACK_DIR = path.resolve(process.cwd(), 'db', 'rollback');

/** Apply rollback SQL files in reverse order, then clear their migration rows. */
export async function runRollback(): Promise<void> {
  const connection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.name,
    multipleStatements: true,
    allowPublicKeyRetrieval: true
  });

  try {
    const files = (await readdir(ROLLBACK_DIR)).filter((file) => file.endsWith('.sql')).sort().reverse();
    for (const file of files) {
      const sql = (await readFile(path.join(ROLLBACK_DIR, file), 'utf8')).trim();
      if (!sql) continue;
      await connection.query(sql);
      await connection.query('DELETE FROM schema_migrations WHERE version = ?', [file]);
      console.log(`[rollback] ${file}`);
    }
  } finally {
    await connection.end();
  }
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  assertConfig();
  runRollback()
    .then(() => console.log('[rollback] done'))
    .catch((error: unknown) => {
      console.error('[rollback] failed', error);
      process.exitCode = 1;
    });
}
