import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
export function dashboardSummary(
  db: DatabaseSync,
  userId: string,
  now = Date.now()
) {
  const count = (sql: string, ...values: SQLInputValue[]) =>
    Number(db.prepare(sql).get(...values)!.total);
  return {
    assets: count(
      'SELECT count(*) AS total FROM assets WHERE user_id = ?',
      userId
    ),
    openWorkOrders: count(
      "SELECT count(*) AS total FROM work_orders WHERE user_id = ? AND status IN ('open','in_progress')",
      userId
    ),
    reports: count(
      'SELECT count(*) AS total FROM reports WHERE user_id = ?',
      userId
    ),
    reportsAwaitingReview: count(
      "SELECT count(*) AS total FROM reports WHERE user_id = ? AND status = 'new'",
      userId
    ),
    samplesReceivedLast24Hours: count(
      'SELECT count(*) AS total FROM telemetry WHERE user_id = ? AND received_at >= ?',
      userId,
      new Date(now - 86400000).toISOString()
    ),
    generatedAt: new Date(now).toISOString(),
  };
}
export function listAudit(
  db: DatabaseSync,
  userId: string,
  limit: number,
  offset: number
) {
  return {
    items: db
      .prepare(
        'SELECT id, event, resource_id, metadata_json, created_at FROM audit_events WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(userId, limit, offset)
      .map((row) => ({
        id: row.id,
        event: row.event,
        resourceId: row.resource_id,
        metadata: JSON.parse(String(row.metadata_json)),
        createdAt: row.created_at,
      })),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM audit_events WHERE user_id = ?')
        .get(userId)!.total
    ),
    limit,
    offset,
  };
}
