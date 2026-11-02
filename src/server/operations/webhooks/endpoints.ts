import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { webhookEvents, type WebhookEvent } from '@/lib/webhook-events';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound, versionConflict } from '../../errors';
import { consumeLimits } from '../../rate-limit';
import { verifyPassword } from '../../security';
import { consumeSecondFactor, requireSecondFactor } from '../../mfa';
import { openSecret, sealSecret, webhookContext } from '../../secret-box';
import { webhookUrlProblem } from '../../webhook-transport';
import type { User } from '../../auth';
import { abandonPending } from './queue';

export const WEBHOOK_LIMIT = 10;

const urlSchema = z
  .string()
  .trim()
  .max(2048)
  .superRefine((value, context) => {
    const problem = webhookUrlProblem(value);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });
const eventsSchema = z
  .array(z.enum(webhookEvents))
  .min(1)
  .max(webhookEvents.length)
  .refine(
    (events) => new Set(events).size === events.length,
    'Duplicate events are not allowed.'
  );
const password = z.string().min(1).max(128);
/** Required with the password when the account has two-factor authentication on. */
const code = z.string().trim().min(6).max(32).optional();
const version = z.number().int().positive();
export const webhookCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    url: urlSchema,
    events: eventsSchema,
    password,
    code,
  })
  .strict();
export const webhookPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    url: urlSchema.optional(),
    events: eventsSchema.optional(),
    enabled: z.boolean().optional(),
    password: password.optional(),
    code,
    version,
  })
  .strict()
  .refine(
    (data) =>
      ['name', 'url', 'events', 'enabled'].some(
        (key) => data[key as keyof typeof data] !== undefined
      ),
    'Change at least one field.'
  )
  .refine((data) => data.url === undefined || data.password !== undefined, {
    message: 'Confirm your password to change where events are sent.',
    path: ['password'],
  });
export const webhookVersionSchema = z.object({ version }).strict();
export const webhookRotateSchema = z
  .object({ password, code, version })
  .strict();

export type Webhook = {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  secretPrefix: string;
  failureStreak: number;
  lastDeliveryAt: string | null;
  lastStatus: 'delivered' | 'failed' | null;
  pending: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

/** The first characters of the signing secret, so owners can match it to a receiver. */
function secretPrefix(row: Record<string, unknown>) {
  try {
    return openSecret(String(row.secret), webhookContext(String(row.id))).slice(
      0,
      12
    );
  } catch {
    // Listing must not fail because a key is missing; delivery reports the problem.
    return 'unavailable';
  }
}
function webhook(row: Record<string, unknown>): Webhook {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    events: JSON.parse(String(row.events_json)),
    enabled: Number(row.enabled) === 1,
    secretPrefix: secretPrefix(row),
    failureStreak: Number(row.failure_streak),
    lastDeliveryAt:
      row.last_delivery_at === null ? null : String(row.last_delivery_at),
    lastStatus:
      row.last_status === null
        ? null
        : (String(row.last_status) as Webhook['lastStatus']),
    pending: Number(row.pending ?? 0),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const SELECT_HOOK =
  "SELECT h.*, (SELECT count(*) FROM webhook_deliveries d WHERE d.webhook_id = h.id AND d.status = 'pending') AS pending FROM webhooks h";

export function getWebhook(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_HOOK + ' WHERE h.id = ? AND h.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return webhook(row);
}
export function listWebhooks(db: DatabaseSync, userId: string) {
  return {
    items: db
      .prepare(SELECT_HOOK + ' WHERE h.user_id = ? ORDER BY h.created_at, h.id')
      .all(userId)
      .map(webhook),
  };
}

async function confirmPassword(
  db: DatabaseSync,
  user: User,
  value: string,
  now: number
) {
  consumeLimits(
    db,
    user.id,
    [{ scope: 'webhook-credential', maximum: 10, windowMs: 900000 }],
    now
  );
  const hash = String(
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)
      ?.password_hash || ''
  );
  if (!(await verifyPassword(value, hash)))
    throw new ApiError(
      401,
      'INVALID_CREDENTIALS',
      'Current password is incorrect.'
    );
  return hash;
}
/** The password must not have changed while it was being verified. */
function samePassword(db: DatabaseSync, user: User, hash: string) {
  if (
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)
      ?.password_hash !== hash
  )
    throw new ApiError(
      409,
      'CONFLICT',
      'Account changed. Sign in again before changing webhooks.'
    );
}
const newSecret = () => 'whsec_' + randomBytes(32).toString('base64url');

/** Create a webhook. The signing secret is returned only here and on rotation. */
export async function createWebhook(
  db: DatabaseSync,
  user: User,
  input: z.infer<typeof webhookCreateSchema>,
  now = Date.now()
) {
  const hash = await confirmPassword(db, user, input.password, now);
  const stepUp = requireSecondFactor(db, user.id, input.code, now);
  return transaction(db, () => {
    samePassword(db, user, hash);
    if (stepUp) consumeSecondFactor(db, user.id, input.code!, now);
    const count = Number(
      db
        .prepare('SELECT count(*) AS total FROM webhooks WHERE user_id = ?')
        .get(user.id)!.total
    );
    if (count >= WEBHOOK_LIMIT)
      throw new ApiError(
        409,
        'WEBHOOK_LIMIT',
        `Delete a webhook before adding another. The limit is ${WEBHOOK_LIMIT}.`
      );
    const id = randomUUID();
    const secret = newSecret();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO webhooks (id, user_id, name, url, secret, events_json, enabled, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)'
    ).run(
      id,
      user.id,
      input.name,
      input.url,
      sealSecret(secret, webhookContext(id)),
      JSON.stringify(input.events),
      stamp,
      stamp
    );
    audit(db, user.id, 'webhook.created', id, {}, now);
    return { webhook: getWebhook(db, user.id, id), secret };
  });
}

function current(
  db: DatabaseSync,
  userId: string,
  id: string,
  expected: number
) {
  const old = getWebhook(db, userId, id);
  if (old.version !== expected)
    throw versionConflict(
      old.version,
      'This webhook changed. Reload before editing.'
    );
  return old;
}

export async function patchWebhook(
  db: DatabaseSync,
  user: User,
  id: string,
  input: z.infer<typeof webhookPatchSchema>,
  now = Date.now()
) {
  getWebhook(db, user.id, id);
  const hash =
    input.password === undefined
      ? null
      : await confirmPassword(db, user, input.password, now);
  // Changing where events go is as sensitive as creating the webhook.
  const stepUp =
    hash !== null && requireSecondFactor(db, user.id, input.code, now);
  return transaction(db, () => {
    if (hash) samePassword(db, user, hash);
    if (stepUp) consumeSecondFactor(db, user.id, input.code!, now);
    const old = current(db, user.id, id, input.version);
    const enabled = input.enabled ?? old.enabled;
    db.prepare(
      'UPDATE webhooks SET name = ?, url = ?, events_json = ?, enabled = ?, failure_streak = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.name ?? old.name,
      input.url ?? old.url,
      JSON.stringify(input.events ?? old.events),
      enabled ? 1 : 0,
      enabled && !old.enabled ? 0 : old.failureStreak,
      new Date(now).toISOString(),
      id,
      user.id
    );
    if (!enabled && old.enabled)
      abandonPending(db, id, 'The webhook was disabled.', now);
    audit(
      db,
      user.id,
      'webhook.updated',
      id,
      {
        version: old.version + 1,
        enabled,
        ...(input.url !== undefined && input.url !== old.url
          ? { urlChanged: true }
          : {}),
      },
      now
    );
    return getWebhook(db, user.id, id);
  });
}

export async function rotateWebhookSecret(
  db: DatabaseSync,
  user: User,
  id: string,
  input: z.infer<typeof webhookRotateSchema>,
  now = Date.now()
) {
  getWebhook(db, user.id, id);
  const hash = await confirmPassword(db, user, input.password, now);
  const stepUp = requireSecondFactor(db, user.id, input.code, now);
  return transaction(db, () => {
    samePassword(db, user, hash);
    if (stepUp) consumeSecondFactor(db, user.id, input.code!, now);
    const old = current(db, user.id, id, input.version);
    const secret = newSecret();
    db.prepare(
      'UPDATE webhooks SET secret = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      sealSecret(secret, webhookContext(id)),
      new Date(now).toISOString(),
      id,
      user.id
    );
    audit(
      db,
      user.id,
      'webhook.secret_rotated',
      id,
      { version: old.version + 1 },
      now
    );
    return { webhook: getWebhook(db, user.id, id), secret };
  });
}

export function deleteWebhook(
  db: DatabaseSync,
  userId: string,
  id: string,
  expected: number,
  now = Date.now()
) {
  transaction(db, () => {
    current(db, userId, id, expected);
    db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id);
    db.prepare('DELETE FROM webhooks WHERE id = ? AND user_id = ?').run(
      id,
      userId
    );
    audit(db, userId, 'webhook.deleted', id, {}, now);
  });
}
