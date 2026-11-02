import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { webhookEvents, type WebhookEvent } from '@/lib/webhook-events';
import { audit, onAudit, withoutActor } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound, versionConflict } from '../errors';
import { logger, type ServiceLog } from '../logger';
import { consumeLimits } from '../rate-limit';
import { verifyPassword } from '../security';
import { consumeSecondFactor, requireSecondFactor } from '../mfa';
import { openSecret, sealSecret, webhookContext } from '../secret-box';
import {
  createWebhookTransport,
  signPayload,
  webhookUrlProblem,
  type WebhookTransport,
} from '../webhook-transport';
import type { User } from '../auth';
import { getAlert } from './alerts';
import { getOrder } from './work-orders';
import { getPart } from './inventory';
import { getPurchaseOrder } from './purchase-orders';
import { getWorkRequest } from './work-requests';
import { nextSlaDue, sweepSlaBreaches } from './sla';

export const WEBHOOK_LIMIT = 10;
/** Pending deliveries kept per webhook; later events are recorded as failed. */
export const WEBHOOK_QUEUE_LIMIT = 500;
/** Wait before attempt n + 1 (the first attempt is immediate); six attempts over ~8.6 h. */
export const WEBHOOK_BACKOFF_MS = [60000, 300000, 1800000, 7200000, 21600000];
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_BACKOFF_MS.length + 1;
/** Consecutive deliveries that exhaust their retries before a webhook is disabled. */
export const WEBHOOK_DISABLE_AFTER = 5;
// A claimed delivery is not picked again for this long. The transport's overall deadline
// (10 s) must stay well inside it so a slow endpoint is never sent the same delivery twice.
const LEASE_MS = 60000;
const BATCH = 20;
/** Deliveries per webhook in one batch, so one slow receiver cannot crowd out the rest. */
const PER_WEBHOOK = 2;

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
export const deliveryFiltersSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    status: z.enum(['pending', 'delivered', 'failed']).optional(),
  })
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
export type WebhookDelivery = {
  id: string;
  webhookId: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  nextAttemptAt: string | null;
  responseStatus: number | null;
  error: string | null;
  payload: unknown;
  createdAt: string;
  completedAt: string | null;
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
function delivery(row: Record<string, unknown>): WebhookDelivery {
  return {
    id: String(row.id),
    webhookId: String(row.webhook_id),
    event: String(row.event),
    status: String(row.status) as WebhookDelivery['status'],
    attempts: Number(row.attempts),
    nextAttemptAt:
      row.next_attempt_ms === null
        ? null
        : new Date(Number(row.next_attempt_ms)).toISOString(),
    responseStatus:
      row.response_status === null ? null : Number(row.response_status),
    error: row.error === null ? null : String(row.error),
    payload: JSON.parse(String(row.payload_json)),
    createdAt: String(row.created_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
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
/** Fail queued deliveries, for example when a webhook is disabled. */
function abandonPending(
  db: DatabaseSync,
  webhookId: string,
  reason: string,
  now: number
) {
  db.prepare(
    "UPDATE webhook_deliveries SET status = 'failed', next_attempt_ms = NULL, error = ?, completed_at = ? WHERE webhook_id = ? AND status = 'pending'"
  ).run(reason, new Date(now).toISOString(), webhookId);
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

export function listDeliveries(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  filters: z.infer<typeof deliveryFiltersSchema>
) {
  getWebhook(db, userId, webhookId);
  const status = filters.status ? ' AND status = ?' : '';
  return {
    items: db
      .prepare(
        `SELECT * FROM webhook_deliveries WHERE webhook_id = ? AND user_id = ?${status} ORDER BY created_at DESC, rowid DESC LIMIT ?`
      )
      .all(
        webhookId,
        userId,
        ...(filters.status ? [filters.status] : []),
        filters.limit
      )
      .map(delivery),
  };
}

function enqueue(
  db: DatabaseSync,
  userId: string,
  hook: { id: string },
  event: string,
  data: Record<string, unknown>,
  now: number
) {
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  const payload = JSON.stringify({ id, event, createdAt: stamp, data });
  const queued = Number(
    db
      .prepare(
        "SELECT count(*) AS total FROM webhook_deliveries WHERE webhook_id = ? AND status = 'pending'"
      )
      .get(hook.id)!.total
  );
  const full = queued >= WEBHOOK_QUEUE_LIMIT;
  db.prepare(
    'INSERT INTO webhook_deliveries (id, user_id, webhook_id, event, payload_json, status, attempts, next_attempt_ms, error, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)'
  ).run(
    id,
    userId,
    hook.id,
    event,
    payload,
    full ? 'failed' : 'pending',
    full ? null : now,
    full ? 'The delivery queue for this webhook is full.' : null,
    stamp,
    full ? stamp : null
  );
  return { id, queued: !full };
}

/** Requeue a finished delivery for another round of attempts. */
export function redeliver(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  deliveryId: string,
  now = Date.now()
) {
  // Each redelivery is a real outbound request, so it has its own budget.
  consumeLimits(
    db,
    userId,
    [{ scope: 'webhook-redeliver', maximum: 30, windowMs: 600000 }],
    now
  );
  const result = transaction(db, () => {
    const hook = getWebhook(db, userId, webhookId);
    if (!hook.enabled)
      throw new ApiError(
        409,
        'WEBHOOK_DISABLED',
        'Enable the webhook before redelivering events.'
      );
    const row = db
      .prepare(
        'SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ? AND user_id = ?'
      )
      .get(deliveryId, webhookId, userId);
    if (!row) throw notFound();
    const old = delivery(row);
    if (old.status === 'pending')
      throw new ApiError(
        409,
        'DELIVERY_PENDING',
        'This delivery is already queued.'
      );
    const payload = old.payload as { data: Record<string, unknown> };
    const queued = enqueue(db, userId, hook, old.event, payload.data, now);
    audit(db, userId, 'webhook.redelivered', webhookId, {}, now);
    return queued;
  });
  if (result.queued) scheduleWebhookDispatch(db);
  return getDelivery(db, userId, webhookId, result.id);
}

function getDelivery(
  db: DatabaseSync,
  userId: string,
  webhookId: string,
  id: string
) {
  return delivery(
    db
      .prepare(
        'SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ? AND user_id = ?'
      )
      .get(id, webhookId, userId)!
  );
}

/** Queue a test event and deliver it now, returning the outcome. */
export async function testWebhook(
  db: DatabaseSync,
  userId: string,
  id: string,
  now = Date.now()
) {
  consumeLimits(
    db,
    userId,
    [{ scope: 'webhook-test', maximum: 10, windowMs: 600000 }],
    now
  );
  const queued = transaction(db, () => {
    const hook = getWebhook(db, userId, id);
    if (!hook.enabled)
      throw new ApiError(
        409,
        'WEBHOOK_DISABLED',
        'Enable the webhook before sending a test event.'
      );
    audit(db, userId, 'webhook.tested', id, {}, now);
    return enqueue(
      db,
      userId,
      hook,
      'webhook.test',
      { message: 'FactoryMind test event.' },
      now
    );
  });
  if (queued.queued) await deliverOne(db, queued.id, now);
  return getDelivery(db, userId, id, queued.id);
}

/** Payload data for each published event, read inside the recording transaction. */
const publishers: Record<
  string,
  {
    event: WebhookEvent;
    data: (
      db: DatabaseSync,
      userId: string,
      id: string,
      now: number,
      metadata: Record<string, unknown>
    ) => object;
  }
> = {
  'alert.opened': { event: 'alert.opened', data: alertData },
  'alert.reopened': { event: 'alert.reopened', data: alertData },
  // An operator returning an acknowledged alert to open is also a reopening.
  'alert.open': { event: 'alert.reopened', data: alertData },
  'alert.acknowledged': { event: 'alert.acknowledged', data: alertData },
  'alert.resolved': { event: 'alert.resolved', data: alertData },
  'work_order.created': { event: 'work_order.created', data: orderData },
  'work_order.assigned': { event: 'work_order.assigned', data: orderData },
  'work_order.completed': { event: 'work_order.completed', data: orderData },
  'work_order.sla_breached': {
    event: 'work_order.sla_breached',
    data: (db, userId, id, now, metadata) => ({
      ...orderData(db, userId, id, now),
      breach: { target: metadata.target, dueAt: metadata.dueAt },
    }),
  },
  'part.reorder_needed': {
    event: 'part.reorder_needed',
    data: (db, userId, id) => ({ part: getPart(db, userId, id) }),
  },
  'purchase_order.received': {
    event: 'purchase_order.received',
    data: (db, userId, id) => ({
      purchaseOrder: getPurchaseOrder(db, userId, id),
    }),
  },
  'work_request.created': {
    event: 'work_request.created',
    data: (db, userId, id) => ({
      workRequest: getWorkRequest(db, userId, id),
    }),
  },
};
function alertData(db: DatabaseSync, userId: string, id: string) {
  return { alert: getAlert(db, userId, id) };
}
function orderData(db: DatabaseSync, userId: string, id: string, now: number) {
  return { workOrder: getOrder(db, userId, id, now) };
}

/** Audit listener: queue a delivery for each enabled webhook subscribed to the event. */
export function publishAuditEvent(
  db: DatabaseSync,
  userId: string,
  auditEvent: string,
  resourceId: string | null,
  now: number,
  metadata: Record<string, unknown> = {}
) {
  const publisher = publishers[auditEvent];
  if (!publisher || !resourceId) return;
  const hooks = db
    .prepare(
      'SELECT id, events_json FROM webhooks WHERE user_id = ? AND enabled = 1'
    )
    .all(userId)
    .filter((row) =>
      (JSON.parse(String(row.events_json)) as string[]).includes(
        publisher.event
      )
    );
  if (!hooks.length) return;
  const data = publisher.data(db, userId, resourceId, now, metadata);
  let queued = false;
  for (const hook of hooks)
    queued =
      enqueue(
        db,
        userId,
        { id: String(hook.id) },
        publisher.event,
        data as Record<string, unknown>,
        now
      ).queued || queued;
  // Runs after the current synchronous transaction has committed (or rolled back).
  if (queued) scheduleWebhookDispatch(db);
}
onAudit(publishAuditEvent);

/** An order opened or changed with a running clock may fall due before the next wake-up. */
function wakeForSlaClock(
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null
) {
  if (
    resourceId &&
    (event === 'work_order.created' || event === 'work_order.updated') &&
    db
      .prepare(
        'SELECT 1 FROM work_orders WHERE id = ? AND user_id = ? AND (sla_response_due_at IS NOT NULL OR sla_resolution_due_at IS NOT NULL)'
      )
      .get(resourceId, userId)
  )
    scheduleWebhookDispatch(db);
}
onAudit(wakeForSlaClock);

type DispatchState = {
  running: boolean;
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type DispatchConfig = {
  transport: WebhookTransport;
  /** Deliver automatically after events are queued and when retries fall due. */
  automatic: boolean;
  log?: ServiceLog;
};
const runtime = ((
  globalThis as typeof globalThis & {
    __factoryMindWebhooks?: {
      config: DispatchConfig;
      states: WeakMap<DatabaseSync, DispatchState>;
    };
  }
).__factoryMindWebhooks ??= {
  // The logger is looked up when used: reading it here would run during module
  // initialisation, before a circular import chain has finished defining it.
  config: { transport: createWebhookTransport(), automatic: true },
  states: new WeakMap(),
});
export function configureWebhookDispatch(changes: Partial<DispatchConfig>) {
  const previous = { ...runtime.config };
  Object.assign(runtime.config, changes);
  return () => Object.assign(runtime.config, previous);
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** Attempt one claimed delivery and record the result. */
async function deliverOne(db: DatabaseSync, id: string, now: number) {
  const row = db
    .prepare(
      "SELECT d.*, h.url, h.secret, h.enabled FROM webhook_deliveries d JOIN webhooks h ON h.id = d.webhook_id WHERE d.id = ? AND d.status = 'pending'"
    )
    .get(id);
  if (!row) return;
  // Claim the delivery: a crash mid-send retries it after the lease.
  const claimed = db
    .prepare(
      "UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_ms = ? WHERE id = ? AND status = 'pending' AND attempts = ?"
    )
    .run(now + LEASE_MS, id, Number(row.attempts)).changes;
  if (!claimed) return;
  const attempts = Number(row.attempts) + 1;
  const body = String(row.payload_json);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const secret = openSecret(
      String(row.secret),
      webhookContext(String(row.webhook_id))
    );
    const response = await runtime.config.transport({
      url: String(row.url),
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'FactoryMind-Webhooks/1',
        'X-FactoryMind-Event': String(row.event),
        'X-FactoryMind-Delivery': id,
        'X-FactoryMind-Signature': signPayload(secret, body, now),
      },
    });
    status = response.status;
    if (status < 200 || status >= 300)
      error = `The endpoint answered HTTP ${status}.`;
  } catch (cause) {
    error = errorMessage(cause);
  }
  const finished = Date.now();
  try {
    transaction(db, () => {
      const stamp = new Date(Math.max(finished, now)).toISOString();
      const hookId = String(row.webhook_id);
      // A delivery cancelled meanwhile (webhook disabled or deleted) records nothing.
      const update = (sql: string, ...values: (string | number | null)[]) =>
        Number(db.prepare(sql).run(...values, id).changes) === 1;
      if (!error) {
        if (
          !update(
            "UPDATE webhook_deliveries SET status = 'delivered', next_attempt_ms = NULL, response_status = ?, error = NULL, completed_at = ? WHERE id = ? AND status = 'pending'",
            status,
            stamp
          )
        )
          return;
        db.prepare(
          "UPDATE webhooks SET last_delivery_at = ?, last_status = 'delivered', failure_streak = 0 WHERE id = ?"
        ).run(stamp, hookId);
        return;
      }
      if (attempts < WEBHOOK_MAX_ATTEMPTS) {
        update(
          "UPDATE webhook_deliveries SET next_attempt_ms = ?, response_status = ?, error = ? WHERE id = ? AND status = 'pending'",
          now + WEBHOOK_BACKOFF_MS[attempts - 1],
          status,
          error
        );
        return;
      }
      if (
        !update(
          "UPDATE webhook_deliveries SET status = 'failed', next_attempt_ms = NULL, response_status = ?, error = ?, completed_at = ? WHERE id = ? AND status = 'pending'",
          status,
          error,
          stamp
        )
      )
        return;
      db.prepare(
        "UPDATE webhooks SET last_delivery_at = ?, last_status = 'failed', failure_streak = failure_streak + 1 WHERE id = ?"
      ).run(stamp, hookId);
      const streak = Number(
        db
          .prepare('SELECT failure_streak FROM webhooks WHERE id = ?')
          .get(hookId)?.failure_streak ?? 0
      );
      // Read the current state: another delivery or the owner may have disabled it already.
      if (
        streak >= WEBHOOK_DISABLE_AFTER &&
        Number(
          db
            .prepare(
              'UPDATE webhooks SET enabled = 0, version = version + 1, updated_at = ? WHERE id = ? AND enabled = 1'
            )
            .run(stamp, hookId).changes
        ) === 1
      ) {
        abandonPending(
          db,
          hookId,
          'The webhook was disabled after repeated failures.',
          finished
        );
        audit(
          db,
          String(row.user_id),
          'webhook.disabled',
          hookId,
          { failureStreak: streak },
          finished
        );
      }
    });
  } catch (cause) {
    // The webhook may have been deleted while the request was in flight.
    (runtime.config.log ?? logger).warn({
      event: 'webhook.record_failed',
      error: errorMessage(cause),
    });
  }
}

/**
 * Deliver one batch of due deliveries, taking at most two per webhook and the oldest
 * first from each, so every receiver gets a turn. Returns how many were attempted.
 */
export async function dispatchWebhooks(db: DatabaseSync, now = Date.now()) {
  const due = db
    .prepare(
      `SELECT id FROM (
         SELECT id, next_attempt_ms, created_at,
           row_number() OVER (PARTITION BY webhook_id ORDER BY next_attempt_ms, created_at, id) AS turn
         FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_ms <= ?)
       WHERE turn <= ? ORDER BY turn, next_attempt_ms, created_at LIMIT ?`
    )
    .all(now, PER_WEBHOOK, BATCH)
    .map((row) => String(row.id));
  await Promise.all(due.map((id) => deliverOne(db, id, now)));
  return due.length;
}

/** The next time a pending delivery falls due, if any. */
function nextDue(db: DatabaseSync) {
  const value = db
    .prepare(
      "SELECT min(next_attempt_ms) AS due FROM webhook_deliveries WHERE status = 'pending'"
    )
    .get()?.due;
  return value === null || value === undefined ? null : Number(value);
}

/**
 * Deliver due events in the background for this process, then sleep until the next retry
 * or service-level clock falls due. Each round first records the clocks that ran out,
 * since their breaches queue deliveries of their own. Safe to call often: concurrent calls
 * coalesce into one loop per database.
 */
export function scheduleWebhookDispatch(db: DatabaseSync) {
  if (!runtime.config.automatic) return;
  let state = runtime.states.get(db);
  if (!state)
    runtime.states.set(db, (state = { running: false, again: false }));
  if (state.running) {
    state.again = true;
    return;
  }
  const active = state;
  active.running = true;
  // The loop serves every account; it must not attribute its audit entries to whichever
  // request happened to start it.
  withoutActor(() =>
    setImmediate(async () => {
      try {
        do {
          active.again = false;
          // One batch per turn of the event loop, so a long backlog of breaches does not
          // hold up requests.
          while (sweepSlaBreaches(db) > 0)
            await new Promise((resolve) => setImmediate(resolve));
          // Each attempted delivery finishes or moves at least a lease into the future.
          while ((await dispatchWebhooks(db)) > 0);
        } while (active.again);
        const wake = [nextDue(db), nextSlaDue(db)].filter(
          (time) => time !== null
        );
        if (active.timer) clearTimeout(active.timer);
        active.timer = undefined;
        if (wake.length) {
          const due = Math.min(...wake);
          active.timer = setTimeout(
            () => {
              active.timer = undefined;
              scheduleWebhookDispatch(db);
            },
            Math.min(Math.max(due - Date.now(), 0) + 50, 2147483647)
          );
          active.timer.unref?.();
        }
      } catch (cause) {
        // A closed database (shutdown, tests) ends the loop quietly.
        if (db.isOpen)
          (runtime.config.log ?? logger).error({
            event: 'webhook.dispatch_failed',
            error: errorMessage(cause),
          });
      } finally {
        active.running = false;
      }
    })
  );
}
