import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BackendConfig } from './config';
import { ApiError } from './errors';
import { audit } from './audit';
import { transaction } from './database';
import { consumeLimits } from './rate-limit';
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
export function userByToken(
  db: DatabaseSync,
  token?: string,
  now = Date.now()
): User | null {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = db
    .prepare(
      'SELECT u.id, u.email, u.name, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_ms > ?'
    )
    .get(digest(token), now);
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
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run(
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
  input: { email: string; password: string },
  now = Date.now()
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
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires_ms <= ?').run(now);
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(
      digest(token),
      String(row.id),
      now,
      now + config.sessionHours * 3600000
    );
    db.prepare(
      'DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_ms DESC, rowid DESC LIMIT 10)'
    ).run(String(row.id), String(row.id));
    audit(db, String(row.id), 'session.created', null, {}, now);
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
  now = Date.now()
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
  const nextHash = await hashPassword(replacement);
  transaction(db, () => {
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
