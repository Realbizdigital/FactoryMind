import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The person acting during a request. In a shared workspace records belong to the owner,
 * so this is how the audit log tells which member made a change.
 */
const acting = new AsyncLocalStorage<{ actorId: string }>();
export function runAsActor<T>(actorId: string, work: () => T) {
  return acting.run({ actorId }, work);
}
export function currentActor() {
  return acting.getStore()?.actorId ?? null;
}
/** Start work that outlives the request (timers, background loops) with no actor. */
export function withoutActor<T>(work: () => T) {
  return acting.exit(work);
}

type AuditListener = (
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null,
  now: number
) => void;
const listeners: AuditListener[] = [];

/**
 * Run `listener` for every audit event inside the transaction that records it, so work it
 * queues (such as webhook deliveries) commits or rolls back with the change itself.
 */
export function onAudit(listener: AuditListener) {
  if (!listeners.includes(listener)) listeners.push(listener);
}

export function audit(
  db: DatabaseSync,
  userId: string,
  event: string,
  resourceId: string | null,
  metadata: Record<string, string | number | boolean | null> = {},
  now = Date.now()
) {
  const actor = currentActor();
  db.prepare(
    'INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    randomUUID(),
    userId,
    event,
    resourceId,
    JSON.stringify(metadata),
    new Date(now).toISOString(),
    // Only recorded when someone other than the owner acted.
    actor && actor !== userId ? actor : null
  );
  for (const listener of listeners)
    listener(db, userId, event, resourceId, now);
}
