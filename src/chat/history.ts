import type { Pool } from 'mysql2/promise';
import { pool } from '../db.js';
import { logger } from '../util/logger.js';

export interface ChatHistoryMessage {
  id: number;
  ts: number;
  role: 'user' | 'assistant';
  content: string;
  meta: Record<string, unknown> | null;
}

export interface ChatSessionSummary {
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  messages: number;
}

const safeJson = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== 'string') return (value as Record<string, unknown> | null) ?? null;
  try { return JSON.parse(value) as Record<string, unknown>; } catch { return null; }
};

/**
 * Durable chat history + long-term summary. The agent gets the last turns plus
 * this summary, so a reopened session keeps its context without any keyword rules.
 */
export class ChatHistoryStore {
  constructor(private readonly db: Pool = pool, private readonly now: () => number = Date.now) {}

  async ensureSession(sessionId: string, title?: string): Promise<void> {
    const ts = this.now();
    await this.db.execute(
      `INSERT INTO chat_sessions (id, created_at, updated_at, meta) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE updated_at = VALUES(updated_at)`,
      [sessionId, ts, ts, JSON.stringify({ title: title ?? 'Phiên chat' })]
    );
  }

  async append(sessionId: string, role: 'user' | 'assistant', content: string, meta: Record<string, unknown> = {}): Promise<void> {
    try {
      await this.ensureSession(sessionId);
      await this.db.execute(
        'INSERT INTO chat_messages (session_id, ts, role, content, meta) VALUES (?, ?, ?, ?, ?)',
        [sessionId, this.now(), role, content.slice(0, 12000), JSON.stringify(meta)]
      );
    } catch (error) {
      logger.warn('chat_history_failed', { sessionId, role, error });
    }
  }

  async messages(sessionId: string, limit = 200): Promise<ChatHistoryMessage[]> {
    try {
      const [rows] = await this.db.execute(
        'SELECT id, ts, role, content, meta FROM chat_messages WHERE session_id = ? ORDER BY ts ASC, id ASC LIMIT ?',
        [sessionId, Math.max(1, Math.min(500, limit))]
      );
      return (rows as Array<Record<string, unknown>>).map((row) => ({
        id: Number(row.id),
        ts: Number(row.ts),
        role: String(row.role) === 'assistant' ? 'assistant' : 'user',
        content: String(row.content ?? ''),
        meta: safeJson(row.meta)
      }));
    } catch (error) {
      logger.warn('chat_history_read_failed', { sessionId, error });
      return [];
    }
  }

  async sessions(limit = 40): Promise<ChatSessionSummary[]> {
    try {
      const [rows] = await this.db.execute(
        `SELECT s.id, s.created_at, s.updated_at, s.meta,
           (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id) AS messages,
           (SELECT m.content FROM chat_messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.ts ASC LIMIT 1) AS first_user
         FROM chat_sessions s ORDER BY s.updated_at DESC LIMIT ?`,
        [Math.max(1, Math.min(100, limit))]
      );
      return (rows as Array<Record<string, unknown>>).map((row) => {
        const meta = safeJson(row.meta);
        const title = typeof meta?.title === 'string' && meta.title.trim()
          ? meta.title.trim()
          : String(row.first_user ?? 'Phiên chat').slice(0, 60);
        return {
          id: String(row.id),
          createdAt: Number(row.created_at),
          updatedAt: Number(row.updated_at),
          title,
          messages: Number(row.messages ?? 0)
        };
      });
    } catch (error) {
      logger.warn('chat_sessions_read_failed', { error });
      return [];
    }
  }

  async summary(sessionId: string): Promise<string> {
    try {
      const [rows] = await this.db.execute('SELECT meta FROM chat_sessions WHERE id = ?', [sessionId]);
      const row = (rows as Array<Record<string, unknown>>)[0];
      const meta = safeJson(row?.meta);
      return typeof meta?.summary === 'string' ? meta.summary : '';
    } catch {
      return '';
    }
  }

  async setSummary(sessionId: string, summary: string): Promise<void> {
    try {
      await this.ensureSession(sessionId);
      const [rows] = await this.db.execute('SELECT meta FROM chat_sessions WHERE id = ?', [sessionId]);
      const row = (rows as Array<Record<string, unknown>>)[0];
      const meta = { ...(safeJson(row?.meta) ?? {}), summary: summary.slice(0, 4000) };
      await this.db.execute('UPDATE chat_sessions SET meta = ?, updated_at = ? WHERE id = ?', [JSON.stringify(meta), this.now(), sessionId]);
    } catch (error) {
      logger.warn('chat_summary_save_failed', { sessionId, error });
    }
  }
}
