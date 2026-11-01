import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BackendConfig } from './config';
import { ApiError } from './errors';
import { audit } from './audit';
import { transaction } from './database';
import { consumeLimits } from './rate-limit';
import {
  budgetSecondFactor,
  consumeSecondFactor,
  mfaEnabled,
  requireSecondFactor,
} from './mfa';
import {
  digest,
  equalSecret,
  hashPassword,
  verifyPassword,
  DUMMY_PASSWORD_HASH,
} from './security';
export type User = {
  id: string;
  email: string;
  name: string;
  createdAt: string;
};
/** Sessions kept per account; signing in beyond this ends the oldest. */
export const SESSION_LIMIT = 10;
export function userByToken(
  db: DatabaseSync,
  token?: string,
  now = Date.now()
): User | null {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = digest(token);
  const row = db
    .prepare(
      'SELECT u.id, u.email, u.name, u.created_at, s.last_seen_ms FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_ms > ?'
    )
    .get(hash, now);
  // Record activity for the session list, at most every five minutes.
  if (
    row &&
    (row.last_seen_ms === null || Number(row.last_seen_ms) < now - 300000)
  )
    db.prepare('UPDATE sessions SET last_seen_ms = ? WHERE token_hash = ?').run(
      now,
      hash
    );
  return row
    ? {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        createdAt: String(row.created_at),
      }
    : null;
}
export async function register(
  db: DatabaseSync,
  config: BackendConfig,
  input: {
    email: string;
    name: string;
    password: string;
    registrationToken: string;
  },
  now = Date.now()
) {
  consumeLimits(
    db,
    'global',
    [{ scope: 'register', maximum: 10, windowMs: 3600000 }],
    now
  );
  if (
    !config.registrationToken ||
    !equalSecret(input.registrationToken, config.registrationToken)
  )
    throw new ApiError(
      403,
      'REGISTRATION_DISABLED',
      'A valid registration invitation is required.'
    );
  const passwordHash = await hashPassword(input.password);
  const id = randomUUID();
  return transaction(db, () => {
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(input.email))
      throw new ApiError(
        409,
        'ACCOUNT_EXISTS',
        'This account cannot be created.'
      );
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(
      id,
      input.email,
      input.name,
      passwordHash,
      new Date(now).toISOString()
    );
    audit(db, id, 'account.created', id, {}, now);
    return {
      id,
      email: input.email,
      name: input.name,
      createdAt: new Date(now).toISOString(),
    };
  });
}
export async function login(
  db: DatabaseSync,
  config: BackendConfig,
  input: { email: string; password: string; code?: string },
  now = Date.now(),
  userAgent = ''
) {
  consumeLimits(
    db,
    'global',
    [{ scope: 'login-global', maximum: 60, windowMs: 60000 }],
    now
  );
  consumeLimits(
    db,
    digest(input.email),
    [{ scope: 'login-account', maximum: 10, windowMs: 900000 }],
    now
  );
  const row = db
    .prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get(input.email);
  const verified = await verifyPassword(
    input.password,
    row ? String(row.password_hash) : DUMMY_PASSWORD_HASH
  );
  if (!row || !verified)
    throw new ApiError(
      401,
      'INVALID_CREDENTIALS',
      'Email or password is incorrect.'
    );
  // Only a correct password reveals that a second factor is needed.
  if (mfaEnabled(db, String(row.id))) {
    if (!input.code)
      throw new ApiError(
        401,
        'MFA_REQUIRED',
        'Enter the code from your authenticator app or a recovery code.'
      );
    budgetSecondFactor(db, String(row.id), now);
  }
  return transaction(db, () => {
    const current = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(String(row.id));
    if (current?.password_hash !== row.password_hash)
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Email or password is incorrect.'
      );
    const factor =
      input.code === undefined
        ? 'none'
        : consumeSecondFactor(db, String(row.id), input.code, now);
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires_ms <= ?').run(now);
    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms, id, user_agent, last_seen_ms) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      digest(token),
      String(row.id),
      now,
      now + config.sessionHours * 3600000,
      randomUUID(),
      userAgent.slice(0, 200),
      now
    );
    db.prepare(
      'DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_ms DESC, rowid DESC LIMIT ?)'
    ).run(String(row.id), String(row.id), SESSION_LIMIT);
    audit(
      db,
      String(row.id),
      'session.created',
      null,
      factor === 'none' ? {} : { secondFactor: factor },
      now
    );
    return { token, user: userByToken(db, token, now)! };
  });
}
export function logout(
  db: DatabaseSync,
  user: User,
  token: string,
  all = false,
  now = Date.now()
) {
  transaction(db, () => {
    if (all) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    else
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(
        digest(token)
      );
    audit(
      db,
      user.id,
      all ? 'session.revoked_all' : 'session.revoked',
      null,
      {},
      now
    );
  });
}
export async function changePassword(
  db: DatabaseSync,
  user: User,
  current: string,
  replacement: string,
  now = Date.now(),
  code?: string
) {
  consumeLimits(
    db,
    user.id,
    [{ scope: 'password-change', maximum: 5, windowMs: 900000 }],
    now
  );
  const oldHash = String(
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)
      ?.password_hash || ''
  );
  if (!(await verifyPassword(current, oldHash)))
    throw new ApiError(
      401,
      'INVALID_CREDENTIALS',
      'Current password is incorrect.'
    );
  // With two-factor authentication on, a stolen session and password are not enough.
  const stepUp = requireSecondFactor(db, user.id, code, now);
  const nextHash = await hashPassword(replacement);
  transaction(db, () => {
    if (stepUp) consumeSecondFactor(db, user.id, code!, now);
    const update = db
      .prepare(
        'UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?'
      )
      .run(nextHash, user.id, oldHash);
    if (!Number(update.changes))
      throw new ApiError(
        409,
        'CONFLICT',
        'Account changed. Sign in again and retry.'
      );
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    const revokedTokens = Number(
      db
        .prepare(
          'UPDATE api_tokens SET revoked_ms = ? WHERE user_id = ? AND revoked_ms IS NULL'
        )
        .run(now, user.id).changes
    );
    audit(
      db,
      user.id,
      'account.password_changed',
      user.id,
      { revokedTokens },
      now
    );
  });
}
