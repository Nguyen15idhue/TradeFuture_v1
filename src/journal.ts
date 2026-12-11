import { config } from './config.js';
import { pool } from './db.js';
import { logger } from './util/logger.js';

export interface JournalEntry {
  id: number;
  ts: number;
  env: string;
  kind: string;
  refId?: string;
  payload: Record<string, unknown>;
}

export interface JournalFilter {
  kind?: string;
  symbol?: string;
  refId?: string;
  from?: number;
  to?: number;
  limit?: number;
}

type Db = typeof pool;

/** Append-only journal. There is intentionally no update/delete API. */
export class Journal {
  private readonly memory: JournalEntry[] = [];
  private nextId = 1;

  constructor(
    private readonly db: Db | null = pool,
    private readonly now: () => number = Date.now
  ) {}

  async append(kind: string, payload: Record<string, unknown> = {}, refId?: string): Promise<JournalEntry> {
    const entry: JournalEntry = {
      id: 0,
      ts: this.now(),
      env: config.execEnv,
      kind,
      refId,
      payload
    };
    if (!this.db) {
      entry.id = this.nextId++;
      this.memory.push(entry);
      return entry;
    }
    try {
      const [result] = await this.db.execute(
        'INSERT INTO journal (ts, env, kind, ref_id, payload) VALUES (?, ?, ?, ?, ?)',
        [entry.ts, entry.env, entry.kind, entry.refId ?? null, JSON.stringify(entry.payload)]
      );
      entry.id = Number((result as { insertId?: number }).insertId ?? 0);
    } catch (error) {
      logger.warn('journal_append_failed', { kind, error });
      // Never silently lose a trade: keep it in memory for this process.
      entry.id = this.nextId++;
      this.memory.push(entry);
    }
    return entry;
  }

  async list(filter: JournalFilter = {}): Promise<JournalEntry[]> {
    const limit = Math.max(1, Math.min(100_000, filter.limit ?? 500));
    if (!this.db) {
      return this.memory
        .filter((entry) => (!filter.kind || entry.kind === filter.kind)
          && (!filter.symbol || entry.payload.symbol === filter.symbol)
          && (!filter.refId || entry.refId === filter.refId)
          && (filter.from === undefined || entry.ts >= filter.from)
          && (filter.to === undefined || entry.ts <= filter.to))
        .slice(-limit);
    }

    const where: string[] = ['1=1'];
    const params: Array<string | number> = [];
    if (filter.kind) { where.push('kind = ?'); params.push(filter.kind); }
    if (filter.refId) { where.push('ref_id = ?'); params.push(filter.refId); }
    if (filter.from !== undefined) { where.push('ts >= ?'); params.push(filter.from); }
    if (filter.to !== undefined) { where.push('ts <= ?'); params.push(filter.to); }
    if (filter.symbol) {
      where.push("JSON_UNQUOTE(JSON_EXTRACT(payload, '$.symbol')) = ?");
      params.push(filter.symbol);
    }
    params.push(limit);
    const [rows] = await this.db.query(
      `SELECT id, ts, env, kind, ref_id AS refId, payload FROM journal WHERE ${where.join(' AND ')} ORDER BY ts DESC LIMIT ?`,
      params
    );
    const persisted = (rows as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      ts: Number(row.ts),
      env: String(row.env),
      kind: String(row.kind),
      refId: row.refId ? String(row.refId) : undefined,
      payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : (row.payload as Record<string, unknown>) ?? {}
    })).reverse();
    // Include entries that could not be persisted (DB down) so they are not lost.
    const remembered = this.memory.filter((entry) => (!filter.kind || entry.kind === filter.kind)
      && (!filter.symbol || entry.payload.symbol === filter.symbol)
      && (!filter.refId || entry.refId === filter.refId)
      && (filter.from === undefined || entry.ts >= filter.from)
      && (filter.to === undefined || entry.ts <= filter.to));
    return [...persisted, ...remembered].slice(-limit);
  }

  exportCsv(entries: JournalEntry[]): string {
    const header = ['id', 'ts', 'env', 'kind', 'refId', 'payload'];
    const lines = entries.map((entry) => [
      entry.id, entry.ts, entry.env, entry.kind, entry.refId ?? '', JSON.stringify(entry.payload)
    ].map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','));
    return [header.join(','), ...lines].join('\n');
  }

  exportJson(entries: JournalEntry[]): string {
    return JSON.stringify(entries, null, 2);
  }
}
