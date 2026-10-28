import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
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
}
