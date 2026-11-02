import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/** Pending deliveries kept per webhook; later events are recorded as failed. */
export const WEBHOOK_QUEUE_LIMIT = 500;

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

export function delivery(row: Record<string, unknown>): WebhookDelivery {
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

/** Fail queued deliveries, for example when a webhook is disabled. */
export function abandonPending(
  db: DatabaseSync,
  webhookId: string,
  reason: string,
  now: number
) {
  db.prepare(
    "UPDATE webhook_deliveries SET status = 'failed', next_attempt_ms = NULL, error = ?, completed_at = ? WHERE webhook_id = ? AND status = 'pending'"
  ).run(reason, new Date(now).toISOString(), webhookId);
}

export function enqueue(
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
