import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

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
  db.prepare('INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?)').run(
    randomUUID(),
    userId,
    event,
    resourceId,
    JSON.stringify(metadata),
    new Date(now).toISOString()
  );
  for (const listener of listeners)
    listener(db, userId, event, resourceId, now);
}
