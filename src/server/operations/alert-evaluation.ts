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
import { readingOf } from './readings';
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
 *
 * One active alert exists per rule. A breach updates it (the latest reading only when it
 * is the newest breach). A non-breaching sample after the latest breach marks it cleared,
 * keeping the earliest such sample. A breach newer than that recovery clears the mark
 * again and, if the alert had been acknowledged, returns it to open. Late, older breaches
 * count but never undo a newer recovery. Only an operator resolves alerts. Alerting
 * never rejects telemetry; work orders are skipped once the account limit is reached.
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
  const activeAlert = db.prepare(
    "SELECT * FROM alerts WHERE rule_id = ? AND user_id = ? AND status != 'resolved'"
  );
  const markCleared = db.prepare(
    'UPDATE alerts SET cleared_at = ?, updated_at = ? WHERE id = ?'
  );
  const recordBreach = db.prepare(
    'UPDATE alerts SET last_value = ?, peak_value = ?, occurrences = occurrences + 1, last_seen_at = ?, cleared_at = ?, updated_at = ? WHERE id = ?'
  );
  const reopen = db.prepare(
    "UPDATE alerts SET status = 'open', acknowledged_at = NULL, version = version + 1, updated_at = ? WHERE id = ?"
  );
  let opened = 0;
  let updated = 0;
  for (const current of rules) {
    for (const sample of ordered) {
      const value = readingOf(sample.readings, current.metric);
      if (value === undefined) continue;
      const recordedAt = new Date(sample.recordedAt).toISOString();
      const activeRow = activeAlert.get(current.id, userId);
      const active = activeRow ? alert(activeRow) : null;
      if (!breaches(value, current.operator, current.threshold)) {
        if (
          active &&
          recordedAt >= active.lastSeenAt &&
          (active.clearedAt === null || recordedAt < active.clearedAt)
        )
          markCleared.run(recordedAt, stamp, active.id);
        continue;
      }
      if (active) {
        const latest = recordedAt >= active.lastSeenAt;
        const afterRecovery =
          active.clearedAt !== null && recordedAt > active.clearedAt;
        recordBreach.run(
          latest ? value : active.lastValue,
          peak(current.operator, active.peakValue, value),
          latest ? recordedAt : active.lastSeenAt,
          afterRecovery ? null : active.clearedAt,
          stamp,
          active.id
        );
        if (afterRecovery && active.status === 'acknowledged') {
          reopen.run(stamp, active.id);
          audit(
            db,
            userId,
            'alert.reopened',
            active.id,
            { version: active.version + 1 },
            now
          );
        }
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
