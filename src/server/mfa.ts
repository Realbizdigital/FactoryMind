import { createHmac, randomBytes, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { User } from './auth';
import { audit } from './audit';
import { transaction } from './database';
import { ApiError, notFound } from './errors';
import { consumeLimits } from './rate-limit';
import { digest, equalSecret, verifyPassword } from './security';
import { openSecret, sealSecret, totpContext } from './secret-box';

/**
 * Time-based one-time passwords (RFC 6238: HMAC-SHA1, 30-second steps, six digits) and
 * single-use recovery codes. A code is accepted for the current step and one step either
 * side, and each step is accepted at most once per account.
 */
export const TOTP_STEP_SECONDS = 30;
export const RECOVERY_CODE_COUNT = 10;
const ISSUER = 'FactoryMind';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
// No 0/o, 1/l/i: recovery codes are typed from paper.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function base32Encode(bytes: Buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}
export function base32Decode(text: string) {
  const clean = text.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const character of clean) {
    const index = BASE32.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 secret.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

/** The code for one time step. */
export function totpCode(secret: Buffer, step: number, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}
export const currentStep = (now: number) =>
  Math.floor(now / 1000 / TOTP_STEP_SECONDS);
/** The step a code matches within one step of `now`, or null. */
export function matchTotp(secret: string, code: string, now: number) {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secret);
  const step = currentStep(now);
  for (const candidate of [step, step - 1, step + 1])
    if (equalSecret(totpCode(key, candidate), code)) return candidate;
  return null;
}

const normalizeRecovery = (code: string) =>
  code.toLowerCase().replace(/[^a-z0-9]/g, '');
function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = Array.from(
      { length: 10 },
      () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]
    ).join('');
    return raw.slice(0, 5) + '-' + raw.slice(5);
  });
}

type MfaRow = {
  /** Stored seeds, possibly sealed: open them only where a code is checked. */
  secret: string | null;
  pending: string | null;
  enabledAt: string | null;
  lastStep: number | null;
  passwordHash: string;
};
function state(db: DatabaseSync, userId: string): MfaRow {
  const row = db
    .prepare(
      'SELECT totp_secret, totp_pending_secret, totp_enabled_at, totp_last_step, password_hash FROM users WHERE id = ?'
    )
    .get(userId);
  if (!row) throw notFound();
  return {
    secret: row.totp_secret === null ? null : String(row.totp_secret),
    pending:
      row.totp_pending_secret === null ? null : String(row.totp_pending_secret),
    enabledAt:
      row.totp_enabled_at === null ? null : String(row.totp_enabled_at),
    lastStep: row.totp_last_step === null ? null : Number(row.totp_last_step),
    passwordHash: String(row.password_hash),
  };
}
export function mfaEnabled(db: DatabaseSync, userId: string) {
  return state(db, userId).enabledAt !== null;
}

/**
 * Second-factor attempts share one budget per account. Call it before the transaction on
 * every path that accepts a code (rate limits record in their own transaction).
 */
export function budgetSecondFactor(
  db: DatabaseSync,
  userId: string,
  now: number
) {
  consumeLimits(
    db,
    userId,
    [{ scope: 'mfa-verify', maximum: 10, windowMs: 900000 }],
    now
  );
}

/**
 * Check an authenticator or recovery code for an account with two-factor authentication
 * enabled, consuming it. Run inside the caller's transaction so the use commits with the
 * action it authorizes, after `budgetSecondFactor` outside it.
 */
export function consumeSecondFactor(
  db: DatabaseSync,
  userId: string,
  code: string,
  now: number
) {
  const current = state(db, userId);
  if (!current.secret) return 'none' as const;
  // A seed that cannot be opened (encryption key missing or wrong) still lets recovery
  // codes through, and never lets an authenticator code through.
  let seed: string | null = null;
  try {
    seed = openSecret(current.secret, totpContext(userId));
  } catch {
    seed = null;
  }
  const step = seed === null ? null : matchTotp(seed, code.trim(), now);
  if (step !== null) {
    // A step can be used once: a replayed or older code is refused.
    const fresh = db
      .prepare(
        'UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)'
      )
      .run(step, userId, step).changes;
    if (Number(fresh) === 1) return 'totp' as const;
  } else {
    const used = db
      .prepare(
        'UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL'
      )
      .run(
        new Date(now).toISOString(),
        userId,
        digest(normalizeRecovery(code))
      ).changes;
    if (Number(used) === 1) {
      audit(
        db,
        userId,
        'mfa.recovery_code_used',
        userId,
        { remaining: remainingCodes(db, userId) },
        now
      );
      return 'recovery' as const;
    }
  }
  if (seed === null)
    throw new ApiError(
      503,
      'MFA_UNAVAILABLE',
      'Authenticator codes cannot be checked right now. Use a recovery code or contact your administrator.'
    );
  throw new ApiError(
    401,
    'INVALID_MFA_CODE',
    'The authentication code is not valid. Codes can be used once.'
  );
}

function remainingCodes(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare(
        'SELECT count(*) AS total FROM recovery_codes WHERE user_id = ? AND used_at IS NULL'
      )
      .get(userId)!.total
  );
}
function storeRecoveryCodes(db: DatabaseSync, userId: string, now: number) {
  const codes = newRecoveryCodes();
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
  const insert = db.prepare(
    'INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)'
  );
  for (const code of codes)
    insert.run(
      userId,
      digest(normalizeRecovery(code)),
      new Date(now).toISOString()
    );
  return codes;
}

export function mfaStatus(db: DatabaseSync, userId: string) {
  const current = state(db, userId);
  return {
    enabled: current.enabledAt !== null,
    enabledAt: current.enabledAt,
    setupPending: current.enabledAt === null && current.pending !== null,
    recoveryCodesRemaining: current.enabledAt ? remainingCodes(db, userId) : 0,
  };
}

async function requirePassword(
  db: DatabaseSync,
  user: User,
  password: string,
  now: number
) {
  budgetSecondFactor(db, user.id, now);
  const hash = state(db, user.id).passwordHash;
  if (!(await verifyPassword(password, hash)))
    throw new ApiError(
      401,
      'INVALID_CREDENTIALS',
      'Current password is incorrect.'
    );
  return hash;
}
function samePassword(db: DatabaseSync, userId: string, hash: string) {
  if (state(db, userId).passwordHash !== hash)
    throw new ApiError(
      409,
      'CONFLICT',
      'Account changed. Sign in again and retry.'
    );
}

/** Start enrolment: a new secret to add to an authenticator app. */
export async function beginMfaSetup(
  db: DatabaseSync,
  user: User,
  password: string,
  now = Date.now()
) {
  const hash = await requirePassword(db, user, password, now);
  return transaction(db, () => {
    samePassword(db, user.id, hash);
    if (mfaEnabled(db, user.id))
      throw new ApiError(
        409,
        'MFA_ALREADY_ENABLED',
        'Two-factor authentication is already on.'
      );
    const secret = base32Encode(randomBytes(20));
    db.prepare('UPDATE users SET totp_pending_secret = ? WHERE id = ?').run(
      sealSecret(secret, totpContext(user.id)),
      user.id
    );
    audit(db, user.id, 'mfa.setup_started', user.id, {}, now);
    const label = encodeURIComponent(`${ISSUER}:${user.email}`);
    return {
      secret,
      otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SECONDS}`,
    };
  });
}

/**
 * Finish enrolment with a code from the app. Other sessions were created without the
 * second factor, so they are signed out; recovery codes are returned once.
 */
export function enableMfa(
  db: DatabaseSync,
  user: User,
  code: string,
  sessionToken: string | undefined,
  now = Date.now()
) {
  budgetSecondFactor(db, user.id, now);
  return transaction(db, () => {
    const current = state(db, user.id);
    if (current.enabledAt)
      throw new ApiError(
        409,
        'MFA_ALREADY_ENABLED',
        'Two-factor authentication is already on.'
      );
    if (!current.pending)
      throw new ApiError(
        409,
        'MFA_SETUP_REQUIRED',
        'Start two-factor setup before confirming a code.'
      );
    const step = matchTotp(
      openSecret(current.pending, totpContext(user.id)),
      code,
      now
    );
    if (step === null)
      throw new ApiError(
        401,
        'INVALID_MFA_CODE',
        'The code does not match. Check the time on your device and try again.'
      );
    db.prepare(
      'UPDATE users SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled_at = ?, totp_last_step = ? WHERE id = ?'
    ).run(new Date(now).toISOString(), step, user.id);
    const recoveryCodes = storeRecoveryCodes(db, user.id, now);
    const signedOut = Number(
      db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
        .run(user.id, sessionToken ? digest(sessionToken) : '').changes
    );
    audit(db, user.id, 'mfa.enabled', user.id, { signedOut }, now);
    return { enabled: true, recoveryCodes };
  });
}

/** Turn two-factor authentication off; needs the password and a current code. */
export async function disableMfa(
  db: DatabaseSync,
  user: User,
  input: { password: string; code: string },
  now = Date.now()
) {
  const hash = await requirePassword(db, user, input.password, now);
  return transaction(db, () => {
    samePassword(db, user.id, hash);
    if (!mfaEnabled(db, user.id))
      throw new ApiError(
        409,
        'MFA_NOT_ENABLED',
        'Two-factor authentication is not on.'
      );
    consumeSecondFactor(db, user.id, input.code, now);
    db.prepare(
      'UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = ?'
    ).run(user.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
    audit(db, user.id, 'mfa.disabled', user.id, {}, now);
    return { enabled: false };
  });
}

/** Replace every recovery code; earlier ones stop working. */
export async function regenerateRecoveryCodes(
  db: DatabaseSync,
  user: User,
  input: { password: string; code: string },
  now = Date.now()
) {
  const hash = await requirePassword(db, user, input.password, now);
  return transaction(db, () => {
    samePassword(db, user.id, hash);
    if (!mfaEnabled(db, user.id))
      throw new ApiError(
        409,
        'MFA_NOT_ENABLED',
        'Two-factor authentication is not on.'
      );
    consumeSecondFactor(db, user.id, input.code, now);
    const recoveryCodes = storeRecoveryCodes(db, user.id, now);
    audit(db, user.id, 'mfa.recovery_codes_replaced', user.id, {}, now);
    return { recoveryCodes };
  });
}

export type SessionSummary = {
  id: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
  userAgent: string;
  current: boolean;
};
/** The signed-in person's browser sessions, newest first. */
export function listSessions(
  db: DatabaseSync,
  userId: string,
  sessionToken: string | undefined,
  now = Date.now()
): { items: SessionSummary[] } {
  const currentHash = sessionToken ? digest(sessionToken) : '';
  return {
    items: db
      .prepare(
        'SELECT id, token_hash, created_ms, expires_ms, last_seen_ms, user_agent FROM sessions WHERE user_id = ? AND expires_ms > ? ORDER BY created_ms DESC, rowid DESC'
      )
      .all(userId, now)
      .map((row) => ({
        id: String(row.id),
        createdAt: new Date(Number(row.created_ms)).toISOString(),
        expiresAt: new Date(Number(row.expires_ms)).toISOString(),
        lastSeenAt:
          row.last_seen_ms === null
            ? null
            : new Date(Number(row.last_seen_ms)).toISOString(),
        userAgent: String(row.user_agent),
        current: String(row.token_hash) === currentHash,
      })),
  };
}
/** Sign out one session. Returns whether it was the caller's own. */
export function revokeSession(
  db: DatabaseSync,
  userId: string,
  id: string,
  sessionToken: string | undefined,
  now = Date.now()
) {
  return transaction(db, () => {
    const row = db
      .prepare('SELECT token_hash FROM sessions WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!row) throw notFound();
    db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(
      id,
      userId
    );
    audit(db, userId, 'session.revoked', null, { remote: true }, now);
    return {
      current:
        Boolean(sessionToken) &&
        String(row.token_hash) === digest(sessionToken!),
    };
  });
}

/**
 * Operator recovery for an account that lost both its authenticator and its recovery
 * codes: turns the second factor off and signs out every session, so the person signs in
 * with their password and enrols again. Run from the database CLI, never over HTTP.
 */
export function operatorResetMfa(
  db: DatabaseSync,
  email: string,
  now = Date.now()
) {
  return transaction(db, () => {
    const row = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (!row) throw new Error('No account uses that email address.');
    const id = String(row.id);
    const wasEnabled = mfaEnabled(db, id);
    db.prepare(
      'UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = ?'
    ).run(id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(id);
    const signedOut = Number(
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id).changes
    );
    audit(db, id, 'mfa.reset_by_operator', id, { wasEnabled, signedOut }, now);
    return { status: 'reset', wasEnabled, signedOut };
  });
}

/**
 * Step-up check for sensitive actions taken with the password (credentials, webhooks):
 * when two-factor authentication is on, a code is required and budgeted. Call before the
 * transaction; then call `consumeSecondFactor` inside it with the same code.
 */
export function requireSecondFactor(
  db: DatabaseSync,
  userId: string,
  code: string | undefined,
  now: number
) {
  if (!mfaEnabled(db, userId)) return false;
  if (!code)
    throw new ApiError(
      401,
      'MFA_REQUIRED',
      'Enter the code from your authenticator app or a recovery code.'
    );
  budgetSecondFactor(db, userId, now);
  return true;
}
