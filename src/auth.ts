import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { pool } from './db.js';
import { config } from './config.js';
import { logger } from './util/logger.js';

const scryptAsync = promisify(scrypt);
const KEY_LEN = 64;
const DAY_MS = 86_400_000;

export class AuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface AuthUser {
  username: string;
}

export interface AuthSession {
  token: string;
  expiresAt: number;
  user: AuthUser;
}

export interface AuthMeta {
  ip?: string;
  userAgent?: string;
}

export async function hashPassword(password: string, salt = randomBytes(16).toString('hex')): Promise<{ hash: string; salt: string }> {
  const derived = await scryptAsync(password, salt, KEY_LEN) as Buffer;
  return { hash: derived.toString('hex'), salt };
}

export async function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  try {
    const expected = Buffer.from(hash, 'hex');
    const derived = await scryptAsync(password, salt, expected.length) as Buffer;
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

const cleanUsername = (value: unknown): string => String(value ?? '').trim();
const cleanPassword = (value: unknown): string => String(value ?? '');

export class AuthService {
  constructor(private readonly now: () => number = Date.now) {}

  async hasUser(): Promise<boolean> {
    const [rows] = await pool.execute('SELECT id FROM auth_users WHERE id = 1 LIMIT 1');
    return Array.isArray(rows) && rows.length > 0;
  }

  /** Create the one account. Once it exists, setup is permanently closed. */
  async setup(usernameRaw: unknown, passwordRaw: unknown, meta: AuthMeta = {}): Promise<AuthSession> {
    const username = cleanUsername(usernameRaw);
    const password = cleanPassword(passwordRaw);
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
      throw new AuthError('BAD_USERNAME', 'Tên đăng nhập 3–64 ký tự, chỉ chữ/số/._-');
    }
    if (password.length < 8 || password.length > 128) {
      throw new AuthError('BAD_PASSWORD', 'Mật khẩu phải từ 8 đến 128 ký tự');
    }
    if (await this.hasUser()) throw new AuthError('ALREADY_SETUP', 'Tài khoản đã được tạo');
    const { hash, salt } = await hashPassword(password);
    const at = this.now();
    try {
      await pool.execute(
        'INSERT INTO auth_users (id, username, password_hash, password_salt, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
        [username, hash, salt, at, at]
      );
    } catch (error) {
      logger.warn('auth_setup_failed', { error });
      throw new AuthError('ALREADY_SETUP', 'Tài khoản đã được tạo');
    }
    return this.createSession(username, meta);
  }

  async login(usernameRaw: unknown, passwordRaw: unknown, meta: AuthMeta = {}): Promise<AuthSession> {
    const username = cleanUsername(usernameRaw);
    const password = cleanPassword(passwordRaw);
    const [rows] = await pool.execute(
      'SELECT username, password_hash, password_salt FROM auth_users WHERE id = 1 AND username = ? LIMIT 1',
      [username]
    );
    const record = (rows as Array<{ username: string; password_hash: string; password_salt: string }>)[0];
    if (!record) {
      // Do a dummy derive so a missing username is not obviously faster.
      await hashPassword(password, '0'.repeat(32));
      throw new AuthError('INVALID_CREDENTIALS', 'Sai tên đăng nhập hoặc mật khẩu');
    }
    if (!(await verifyPassword(password, record.password_hash, record.password_salt))) {
      throw new AuthError('INVALID_CREDENTIALS', 'Sai tên đăng nhập hoặc mật khẩu');
    }
    return this.createSession(record.username, meta);
  }

  async session(token: string | undefined): Promise<AuthUser | null> {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const at = this.now();
    const [rows] = await pool.execute(
      `SELECT u.username
       FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ? LIMIT 1`,
      [token, at]
    );
    const row = (rows as Array<{ username: string }>)[0];
    if (!row) return null;
    void pool.execute('UPDATE auth_sessions SET last_seen_at = ? WHERE token = ?', [at, token]).catch(() => null);
    return { username: row.username };
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
    await pool.execute('DELETE FROM auth_sessions WHERE token = ?', [token]).catch(() => null);
  }

  private async createSession(username: string, meta: AuthMeta): Promise<AuthSession> {
    const at = this.now();
    const expiresAt = at + config.auth.sessionDays * DAY_MS;
    const token = randomBytes(32).toString('hex');
    await pool.execute(
      'INSERT INTO auth_sessions (token, user_id, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, 1, ?, ?, ?, ?, ?)',
      [token, at, expiresAt, at, meta.ip ?? null, meta.userAgent?.slice(0, 255) ?? null]
    );
    // Keep the table small; expired sessions are useless.
    await pool.execute('DELETE FROM auth_sessions WHERE expires_at < ?', [at]).catch(() => null);
    return { token, expiresAt, user: { username } };
  }
}

export const authService = new AuthService();
