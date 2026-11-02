import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { metadataWithoutHashes } from '../audit';
import type { AuditView } from '../teams';
import { inventorySummary } from './inventory';
export function dashboardSummary(
  db: DatabaseSync,
  userId: string,
  now = Date.now()
) {
  const count = (sql: string, ...values: SQLInputValue[]) =>
    Number(db.prepare(sql).get(...values)!.total);
  const stamp = new Date(now).toISOString();
  const nextDay = new Date(now + 86400000).toISOString();
  const activeOrders = "user_id = ? AND status IN ('open','in_progress')";
  return {
    maintenance: {
      overdue: count(
        'SELECT count(*) AS total FROM work_orders WHERE ' +
          activeOrders +
          ' AND due_at < ?',
        userId,
        stamp
      ),
      dueNext24Hours: count(
        'SELECT count(*) AS total FROM work_orders WHERE ' +
          activeOrders +
          ' AND due_at >= ? AND due_at <= ?',
        userId,
        stamp,
        nextDay
      ),
      critical: count(
        'SELECT count(*) AS total FROM work_orders WHERE ' +
          activeOrders +
          " AND priority = 'critical'",
        userId
      ),
      unscheduled: count(
        'SELECT count(*) AS total FROM work_orders WHERE ' +
          activeOrders +
          ' AND due_at IS NULL',
        userId
      ),
    },
    assetStatus: {
      active: count(
        "SELECT count(*) AS total FROM assets WHERE user_id = ? AND status = 'active'",
        userId
      ),
      maintenance: count(
        "SELECT count(*) AS total FROM assets WHERE user_id = ? AND status = 'maintenance'",
        userId
      ),
      offline: count(
        "SELECT count(*) AS total FROM assets WHERE user_id = ? AND status = 'offline'",
        userId
      ),
      retired: count(
        "SELECT count(*) AS total FROM assets WHERE user_id = ? AND status = 'retired'",
        userId
      ),
    },
    telemetryHealth: {
      windowHours: 24,
      assetsWithoutRecentSamples: count(
        `SELECT count(*) AS total FROM assets a WHERE a.user_id = ? AND a.status != 'retired' AND NOT EXISTS (SELECT 1 FROM telemetry t WHERE t.user_id = a.user_id AND t.asset_id = a.id AND t.recorded_at >= ? AND t.recorded_at <= ?)`,
        userId,
        new Date(now - 86400000).toISOString(),
        stamp
      ),
    },
    alerts: {
      open: count(
        "SELECT count(*) AS total FROM alerts WHERE user_id = ? AND status = 'open'",
        userId
      ),
      acknowledged: count(
        "SELECT count(*) AS total FROM alerts WHERE user_id = ? AND status = 'acknowledged'",
        userId
      ),
      critical: count(
        "SELECT count(*) AS total FROM alerts WHERE user_id = ? AND status != 'resolved' AND severity = 'critical'",
        userId
      ),
    },
    inventory: inventorySummary(db, userId),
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
/**
 * A condition on audit events `e` that holds for the events matching any of the LIKE
 * `patterns` (so ASCII case is ignored and `_` matches any character), with its values.
 * The audit log and the audit stream both hide events through it, so they hide the same.
 */
export function auditEventMatches(patterns: readonly string[]) {
  return {
    sql: patterns.length
      ? '(' + patterns.map(() => 'e.event LIKE ?').join(' OR ') + ')'
      : '0',
    values: patterns,
  };
}

export function listAudit(
  db: DatabaseSync,
  userId: string,
  limit: number,
  offset: number,
  view: AuditView
) {
  const hidden = auditEventMatches(view.hiddenEvents);
  return {
    items: db
      .prepare(
        `SELECT e.id, e.event, e.resource_id, e.metadata_json, e.created_at, e.actor_id, u.name AS actor_name FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.user_id = ? AND NOT ${hidden.sql} ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?`
      )
      .all(userId, ...hidden.values, limit, offset)
      .map((row) => {
        const metadata = JSON.parse(String(row.metadata_json));
        return {
          id: row.id,
          event: row.event,
          resourceId: row.resource_id,
          metadata: view.chainHashes
            ? metadata
            : metadataWithoutHashes(String(row.event), metadata),
          createdAt: row.created_at,
          // Set when a workspace member, rather than the owner, made the change.
          actorId: row.actor_id === null ? null : String(row.actor_id),
          actorName: row.actor_name === null ? null : String(row.actor_name),
        };
      }),
    total: Number(
      db
        .prepare(
          `SELECT count(*) AS total FROM audit_events e WHERE e.user_id = ? AND NOT ${hidden.sql}`
        )
        .get(userId, ...hidden.values)!.total
    ),
    limit,
    offset,
  };
}
