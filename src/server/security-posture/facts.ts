import type { DatabaseSync } from 'node:sqlite';
import { TOKEN_LIMIT } from '../integration-tokens';
import { WEBHOOK_LIMIT } from '../operations';
import {
  isSealed,
  keyRing,
  openSecret,
  webhookContext,
  type KeyRing,
} from '../secret-box';
import { INVITATION_LIMIT, MEMBER_LIMIT } from '../teams';

export type Named = { name: string };
export type Facts = {
  now: number;
  /** The owner's tokens and webhooks are named, and two-factor seeds counted, for the owner only. */
  ownerView: boolean;
  ownerMfa: boolean;
  teamRequiresMfa: boolean;
  members: (Named & { mfa: boolean })[];
  tokens: (Named & {
    scopes: string[];
    assetBound: boolean;
    lastActiveMs: number;
    expiresMs: number;
  })[];
  webhooks: (Named & {
    enabled: boolean;
    failureStreak: number;
    changedMs: number;
    readable: boolean;
  })[];
  encryption: boolean;
  plainSecrets: number;
  invitations: { role: string; createdMs: number }[];
  sessions: number;
  unchainedEvents: number;
};

const NO_KEYS: KeyRing = { current: null, previous: null };
/** The configured keys; an invalid configuration (logged at startup) counts as none. */
function usableKeys() {
  try {
    return keyRing();
  } catch {
    return NO_KEYS;
  }
}
/** Whether a stored secret opens; the opened value is discarded at once. */
function opens(stored: string, context: string, keys: KeyRing) {
  try {
    openSecret(stored, context, keys);
    return true;
  } catch {
    return false;
  }
}

export function readFacts(
  db: DatabaseSync,
  ownerId: string,
  ownerView: boolean,
  now: number
): Facts {
  const keys = usableKeys();
  const owner = db
    .prepare(
      'SELECT totp_enabled_at, team_requires_mfa, totp_secret, totp_pending_secret FROM users WHERE id = ?'
    )
    .get(ownerId)!;
  const webhooks = db
    .prepare(
      'SELECT id, name, secret, enabled, failure_streak, updated_at FROM webhooks WHERE user_id = ? ORDER BY created_at, id LIMIT ?'
    )
    .all(ownerId, WEBHOOK_LIMIT);
  const storedSecrets = [
    ...(ownerView ? [owner.totp_secret, owner.totp_pending_secret] : []),
    ...webhooks.map((row) => row.secret),
  ].filter((value) => value !== null);
  return {
    now,
    ownerView,
    ownerMfa: owner.totp_enabled_at !== null,
    teamRequiresMfa: Number(owner.team_requires_mfa) === 1,
    members: db
      .prepare(
        'SELECT u.name, u.totp_enabled_at FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, u.id LIMIT ?'
      )
      .all(ownerId, MEMBER_LIMIT)
      .map((row) => ({
        name: String(row.name),
        mfa: row.totp_enabled_at !== null,
      })),
    tokens: db
      .prepare(
        'SELECT name, scopes_json, asset_id, created_ms, expires_ms, last_used_ms FROM api_tokens WHERE user_id = ? AND revoked_ms IS NULL AND expires_ms > ? ORDER BY created_ms, id LIMIT ?'
      )
      .all(ownerId, now, TOKEN_LIMIT)
      .map((row) => ({
        name: String(row.name),
        scopes: JSON.parse(String(row.scopes_json)) as string[],
        assetBound: row.asset_id !== null,
        lastActiveMs: Number(row.last_used_ms ?? row.created_ms),
        expiresMs: Number(row.expires_ms),
      })),
    webhooks: webhooks.map((row) => ({
      name: String(row.name),
      enabled: Number(row.enabled) === 1,
      failureStreak: Number(row.failure_streak),
      changedMs: Date.parse(String(row.updated_at)),
      readable: opens(String(row.secret), webhookContext(String(row.id)), keys),
    })),
    encryption: keys.current !== null,
    plainSecrets: storedSecrets.filter((value) => !isSealed(String(value)))
      .length,
    invitations: db
      .prepare(
        'SELECT role, created_at FROM workspace_invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_ms > ? ORDER BY created_at LIMIT ?'
      )
      .all(ownerId, now, INVITATION_LIMIT)
      .map((row) => ({
        role: String(row.role),
        createdMs: Date.parse(String(row.created_at)),
      })),
    sessions: Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM sessions WHERE user_id = ? AND expires_ms > ?'
        )
        .get(ownerId, now)!.total
    ),
    // Events from before the chain predate every chained one, so the count walks only
    // that old range of the date index instead of the whole history.
    unchainedEvents: Number(
      db
        .prepare(
          "SELECT count(*) AS total FROM audit_events WHERE user_id = ? AND seq IS NULL AND created_at <= coalesce((SELECT created_at FROM audit_events WHERE user_id = ? AND seq IS NOT NULL ORDER BY seq LIMIT 1), '9999')"
        )
        .get(ownerId, ownerId)!.total
    ),
  };
}

/** 100 less each finding's penalty, with every severity's total capped. */
