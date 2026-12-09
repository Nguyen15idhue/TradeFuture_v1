import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { assertConfig, config } from './config.js';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'db', 'migrations');

export async function runMigrations(): Promise<void> {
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
    await connection.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(191) NOT NULL PRIMARY KEY,
        applied_at BIGINT NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`
    );

    let files: string[] = [];
    try {
      files = (await readdir(MIGRATIONS_DIR))
        .filter((file) => file.endsWith('.sql'))
        .sort();
    } catch {
      files = [];
    }

    for (const file of files) {
      const [rows] = await connection.query(
        'SELECT 1 FROM schema_migrations WHERE version = ? LIMIT 1',
        [file]
      );
      if (Array.isArray(rows) && rows.length > 0) continue;

      const sql = (await readFile(path.join(MIGRATIONS_DIR, file), 'utf8')).trim();
      if (!sql) continue;
      await connection.query(sql);
      await connection.query(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
        [file, Date.now()]
      );
      console.log(`[migrate] applied ${file}`);
    }
  } finally {
    await connection.end();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  assertConfig();
  runMigrations()
    .then(() => {
      console.log('[migrate] done');
    })
    .catch((error: unknown) => {
      console.error('[migrate] failed', error);
      process.exitCode = 1;
    });
}
