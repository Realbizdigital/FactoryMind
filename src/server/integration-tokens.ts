import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  tokenCreateSchema,
  type IntegrationScope,
  type TokenMetadata,
} from '@/lib/integration-contracts';
import type { z } from 'zod';
import type { User } from './auth';
import { digest, verifyPassword } from './security';
import { consumeLimits } from './rate-limit';
import { transaction } from './database';
import { ApiError, notFound } from './errors';
import { getAsset } from './operations';
import { audit } from './audit';
function metadata(row: Record<string, unknown>): TokenMetadata {
  return {
    id: String(row.id),
    name: String(row.name),
    prefix: String(row.prefix),
    scopes: JSON.parse(String(row.scopes_json)),
    assetId: row.asset_id === null ? null : String(row.asset_id),
    createdAt: new Date(Number(row.created_ms)).toISOString(),
    expiresAt: new Date(Number(row.expires_ms)).toISOString(),
    lastUsedAt:
      row.last_used_ms === null
        ? null
        : new Date(Number(row.last_used_ms)).toISOString(),
    revokedAt:
      row.revoked_ms === null
        ? null
        : new Date(Number(row.revoked_ms)).toISOString(),
  };
}
export function listTokens(db: DatabaseSync, userId: string) {
  return db
    .prepare(
      'SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_ms DESC, id DESC LIMIT 200'
    )
    .all(userId)
    .map(metadata);
}
export async function createToken(
  db: DatabaseSync,
  user: User,
  input: z.infer<typeof tokenCreateSchema>,
  now = Date.now()
) {
  consumeLimits(
    db,
    user.id,
    [{ scope: 'token-create', maximum: 5, windowMs: 900000 }],
    now
  );
  const passwordHash = String(
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)
      ?.password_hash || ''
  );
  if (!(await verifyPassword(input.password, passwordHash)))
    throw new ApiError(
      401,
      'INVALID_CREDENTIALS',
      'Current password is incorrect.'
    );
  return transaction(db, () => {
    if (
      db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)
        ?.password_hash !== passwordHash
    )
      throw new ApiError(
        409,
        'CONFLICT',
        'Account changed. Sign in again before creating credentials.'
      );
    if (input.assetId) getAsset(db, user.id, input.assetId);
    const count = Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM api_tokens WHERE user_id = ? AND revoked_ms IS NULL AND expires_ms > ?'
        )
        .get(user.id, now)!.total
    );
    if (count >= 20)
      throw new ApiError(
        409,
        'TOKEN_LIMIT',
        'Revoke an active token before creating another. The limit is 20.'
      );
    const id = randomUUID();
    const secret = 'fmk_' + randomBytes(32).toString('base64url');
    db.prepare(
      'INSERT INTO api_tokens VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)'
    ).run(
      id,
      user.id,
      input.name,
      digest(secret),
      secret.slice(0, 12),
      JSON.stringify(input.scopes),
      input.assetId || null,
      now,
      now + input.expiresInDays * 86400000
    );
    audit(
      db,
      user.id,
      'api_token.created',
      id,
      {
        scopeCount: input.scopes.length,
        assetBound: Boolean(input.assetId),
        expiresInDays: input.expiresInDays,
      },
      now
    );
    return {
      token: metadata(
        db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id)!
      ),
      secret,
    };
  });
}
export function revokeToken(
  db: DatabaseSync,
  userId: string,
  id: string,
  now = Date.now()
) {
  return transaction(db, () => {
    const row = db
      .prepare('SELECT * FROM api_tokens WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!row) throw notFound();
    if (row.revoked_ms === null) {
      db.prepare('UPDATE api_tokens SET revoked_ms = ? WHERE id = ?').run(
        now,
        id
      );
      audit(db, userId, 'api_token.revoked', id, {}, now);
    }
    return metadata(
      db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id)!
    );
  });
}
export function revokeAllTokens(
  db: DatabaseSync,
  userId: string,
  now = Date.now()
) {
  return transaction(db, () => {
    const count = Number(
      db
        .prepare(
          'UPDATE api_tokens SET revoked_ms = ? WHERE user_id = ? AND revoked_ms IS NULL'
        )
        .run(now, userId).changes
    );
    audit(db, userId, 'api_token.revoked_all', null, { count }, now);
    return { revoked: count };
  });
}
export type TokenAccess = { user: User; credential: TokenMetadata };
export function authenticateToken(
  db: DatabaseSync,
  authorization: string,
  now = Date.now()
): TokenAccess {
  const match = /^Bearer (fmk_[A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!match)
    throw new ApiError(
      401,
      'INVALID_TOKEN',
      'A valid Bearer API token is required.'
    );
  const row = db
    .prepare(
      'SELECT t.*, u.email, u.name AS user_name, u.created_at AS user_created FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_ms IS NULL AND t.expires_ms > ?'
    )
    .get(digest(match[1]), now);
  if (!row)
    throw new ApiError(
      401,
      'INVALID_TOKEN',
      'The API token is invalid, expired or revoked.'
    );
  return {
    user: {
      id: String(row.user_id),
      email: String(row.email),
      name: String(row.user_name),
      createdAt: String(row.user_created),
    },
    credential: metadata(row),
  };
}
function requiredScope(
  path: string,
  method: string
): IntegrationScope | undefined {
  if (path === 'summary' && method === 'GET') return 'summary:read';
  if (path === 'audit' && method === 'GET') return 'audit:read';
  if (path === 'planning/calculate' && method === 'POST')
    return 'planning:calculate';
  if (/^assets\/[^/]+\/telemetry(?:\/summary)?$/.test(path))
    return method === 'GET'
      ? 'telemetry:read'
      : method === 'POST' && !path.endsWith('/summary')
        ? 'telemetry:write'
        : undefined;
  if (/^assets(?:\/[^/]+)?$/.test(path))
    return method === 'GET'
      ? 'assets:read'
      : ['POST', 'PATCH'].includes(method)
        ? 'assets:write'
        : undefined;
  if (/^reports(?:\/[^/]+)?$/.test(path))
    return method === 'GET'
      ? 'reports:read'
      : ['POST', 'PATCH', 'DELETE'].includes(method)
        ? 'reports:write'
        : undefined;
  if (/^work-orders(?:\/[^/]+)?$/.test(path))
    return method === 'GET'
      ? 'work-orders:read'
      : ['POST', 'PATCH'].includes(method)
        ? 'work-orders:write'
        : undefined;
  return undefined;
}
export function authorizeToken(
  access: TokenAccess,
  path: string,
  method: string
) {
  if (path.startsWith('auth/'))
    throw new ApiError(
      403,
      'SESSION_REQUIRED',
      'Account and credential management require a browser session.'
    );
  const scope = requiredScope(path, method);
  if (!scope || !access.credential.scopes.includes(scope))
    throw new ApiError(
      403,
      'INSUFFICIENT_SCOPE',
      'This API token does not permit that operation.'
    );
  if (access.credential.assetId && path !== 'assets') {
    const asset = /^assets\/([^/]+)/.exec(path);
    if (!asset || asset[1] !== access.credential.assetId) throw notFound();
  }
}
export function recordTokenUse(db: DatabaseSync, id: string, now: number) {
  consumeLimits(
    db,
    id,
    [{ scope: 'api-token', maximum: 60, windowMs: 60000 }],
    now
  );
  db.prepare(
    'UPDATE api_tokens SET last_used_ms = ? WHERE id = ? AND (last_used_ms IS NULL OR last_used_ms < ?)'
  ).run(now, id, now - 60000);
}
