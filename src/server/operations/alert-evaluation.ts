import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../audit';
import {
  alert,
  rule,
  RESOLVED_ALERT_LIMIT,
  type AlertOperator,
  type AlertRule,
} from './alerts';
import { countOrders, insertOrder, WORK_ORDER_LIMIT } from './work-orders';

/** Whether a reading breaches a rule threshold. */
export function breaches(
  value: number,
  operator: AlertOperator,
  threshold: number
) {
  switch (operator) {
    case 'gt':
      return value > threshold;
    case 'gte':
      return value >= threshold;
    case 'lt':
      return value < threshold;
    case 'lte':
      return value <= threshold;
  }
}
/** The most extreme value in the breaching direction. */
function peak(operator: AlertOperator, current: number, value: number) {
  return operator === 'gt' || operator === 'gte'
    ? Math.max(current, value)
    : Math.min(current, value);
}
const symbols: Record<AlertOperator, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};
export function describeCondition(
  value: Pick<AlertRule, 'metric' | 'operator' | 'threshold'>
) {
  return `${value.metric} ${symbols[value.operator]} ${value.threshold}`;
}

type Sample = { recordedAt: string; readings: Record<string, number> };
/**
 * Evaluate enabled rules for newly stored samples inside the ingestion transaction.
 * One active alert exists per rule: repeated breaches update it, a non-breaching
 * newer sample marks it cleared, and only an operator resolves it. Alerting never
 * rejects telemetry; work orders are skipped once the account limit is reached.
 */
export function evaluateAlertRules(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  samples: Sample[],
  now: number
) {
  const rules = db
    .prepare(
      'SELECT * FROM alert_rules WHERE user_id = ? AND asset_id = ? AND enabled = 1 ORDER BY created_at, id'
    )
    .all(userId, assetId)
    .map(rule);
  if (!rules.length) return { opened: 0, updated: 0 };
  const ordered = [...samples].sort((a, b) =>
    a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : 0
  );
  const stamp = new Date(now).toISOString();
  let opened = 0;
  let updated = 0;
  for (const current of rules) {
    for (const sample of ordered) {
      const value = sample.readings[current.metric];
      if (value === undefined) continue;
      const recordedAt = new Date(sample.recordedAt).toISOString();
      const activeRow = db
        .prepare(
          "SELECT * FROM alerts WHERE rule_id = ? AND user_id = ? AND status != 'resolved'"
        )
        .get(current.id, userId);
      const active = activeRow ? alert(activeRow) : null;
      if (!breaches(value, current.operator, current.threshold)) {
        if (active && !active.clearedAt && recordedAt >= active.lastSeenAt)
          db.prepare(
            'UPDATE alerts SET cleared_at = ?, updated_at = ? WHERE id = ?'
          ).run(recordedAt, stamp, active.id);
        continue;
      }
      if (active) {
        const newest = recordedAt >= active.lastSeenAt;
        db.prepare(
          'UPDATE alerts SET last_value = ?, peak_value = ?, occurrences = occurrences + 1, last_seen_at = ?, cleared_at = ?, updated_at = ? WHERE id = ?'
        ).run(
          newest ? value : active.lastValue,
          peak(current.operator, active.peakValue, value),
          newest ? recordedAt : active.lastSeenAt,
          newest ? null : active.clearedAt,
          stamp,
          active.id
        );
        updated += 1;
        continue;
      }
      recycleResolvedAlerts(db, userId);
      let workOrderId: string | null = null;
      if (
        current.createWorkOrder &&
        countOrders(db, userId) < WORK_ORDER_LIMIT
      ) {
        workOrderId = insertOrder(
          db,
          userId,
          {
            assetId,
            title: `Alert: ${current.name}`.slice(0, 160),
            description: `Opened automatically when ${describeCondition(current)} was breached with ${value} at ${recordedAt}.`,
            priority: current.severity === 'critical' ? 'critical' : 'high',
            maintenanceType: 'corrective',
          },
          now
        );
        audit(
          db,
          userId,
          'work_order.created',
          workOrderId,
          { source: 'alert' },
          now
        );
      }
      const id = randomUUID();
      db.prepare(
        "INSERT INTO alerts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 1, ?, ?, NULL, NULL, NULL, 1, ?, ?)"
      ).run(
        id,
        userId,
        current.id,
        assetId,
        workOrderId,
        current.name,
        current.metric,
        current.operator,
        current.threshold,
        current.severity,
        value,
        value,
        value,
        recordedAt,
        recordedAt,
        stamp,
        stamp
      );
      audit(
        db,
        userId,
        'alert.opened',
        id,
        { severity: current.severity, workOrder: Boolean(workOrderId) },
        now
      );
      opened += 1;
    }
  }
  return { opened, updated };
}
function recycleResolvedAlerts(db: DatabaseSync, userId: string) {
  const resolved = Number(
    db
      .prepare(
        "SELECT count(*) AS total FROM alerts WHERE user_id = ? AND status = 'resolved'"
      )
      .get(userId)!.total
  );
  if (resolved < RESOLVED_ALERT_LIMIT) return;
  db.prepare(
    "DELETE FROM alerts WHERE id IN (SELECT id FROM alerts WHERE user_id = ? AND status = 'resolved' ORDER BY resolved_at ASC, id ASC LIMIT ?)"
  ).run(userId, resolved - RESOLVED_ALERT_LIMIT + 1);
}
