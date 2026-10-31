import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  alertFiltersSchema,
  alertPatchSchema,
  alertRuleFiltersSchema,
  alertRulePatchSchema,
  type AlertRuleInput,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';
import { countOrders, insertOrder, WORK_ORDER_LIMIT } from './work-orders';

export type AlertOperator = 'gt' | 'gte' | 'lt' | 'lte';
export type AlertSeverity = 'warning' | 'critical';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';
export type AlertRule = {
  id: string;
  assetId: string;
  name: string;
  metric: string;
  operator: AlertOperator;
  threshold: number;
  severity: AlertSeverity;
  enabled: boolean;
  createWorkOrder: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type Alert = {
  id: string;
  ruleId: string | null;
  assetId: string;
  workOrderId: string | null;
  ruleName: string;
  metric: string;
  operator: AlertOperator;
  threshold: number;
  severity: AlertSeverity;
  status: AlertStatus;
  firstValue: number;
  lastValue: number;
  peakValue: number;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  clearedAt: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export const ALERT_RULE_LIMIT = 200;
/** Resolved alerts kept per account; older resolved alerts are recycled first. */
export const RESOLVED_ALERT_LIMIT = 10000;

const nullable = (value: unknown) => (value === null ? null : String(value));
function rule(row: Record<string, unknown>): AlertRule {
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    name: String(row.name),
    metric: String(row.metric),
    operator: String(row.operator) as AlertOperator,
    threshold: Number(row.threshold),
    severity: String(row.severity) as AlertSeverity,
    enabled: Number(row.enabled) === 1,
    createWorkOrder: Number(row.create_work_order) === 1,
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
function alert(row: Record<string, unknown>): Alert {
  return {
    id: String(row.id),
    ruleId: nullable(row.rule_id),
    assetId: String(row.asset_id),
    workOrderId: nullable(row.work_order_id),
    ruleName: String(row.rule_name),
    metric: String(row.metric),
    operator: String(row.operator) as AlertOperator,
    threshold: Number(row.threshold),
    severity: String(row.severity) as AlertSeverity,
    status: String(row.status) as AlertStatus,
    firstValue: Number(row.first_value),
    lastValue: Number(row.last_value),
    peakValue: Number(row.peak_value),
    occurrences: Number(row.occurrences),
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
    clearedAt: nullable(row.cleared_at),
    acknowledgedAt: nullable(row.acknowledged_at),
    resolvedAt: nullable(row.resolved_at),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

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

export function getAlertRule(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM alert_rules WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return rule(row);
}
export function listAlertRules(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof alertRuleFiltersSchema>
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.assetId) {
    where.push('asset_id = ?');
    args.push(filters.assetId);
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        'SELECT * FROM alert_rules WHERE ' +
          clause +
          ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map(rule),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM alert_rules WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
export function createAlertRule(
  db: DatabaseSync,
  userId: string,
  input: AlertRuleInput,
  now = Date.now()
) {
  return transaction(db, () => {
    getAsset(db, userId, input.assetId);
    if (
      Number(
        db
          .prepare(
            'SELECT count(*) AS total FROM alert_rules WHERE user_id = ?'
          )
          .get(userId)!.total
      ) >= ALERT_RULE_LIMIT
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `The account alert rule limit of ${ALERT_RULE_LIMIT} was reached.`
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO alert_rules VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(
      id,
      userId,
      input.assetId,
      input.name,
      input.metric,
      input.operator,
      input.threshold,
      input.severity,
      input.enabled ? 1 : 0,
      input.createWorkOrder ? 1 : 0,
      stamp,
      stamp
    );
    audit(db, userId, 'alert_rule.created', id, {}, now);
    return getAlertRule(db, userId, id);
  });
}
export function patchAlertRule(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof alertRulePatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getAlertRule(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This alert rule changed. Reload before editing.'
      );
    db.prepare(
      'UPDATE alert_rules SET name = ?, metric = ?, operator = ?, threshold = ?, severity = ?, enabled = ?, create_work_order = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.name ?? old.name,
      input.metric ?? old.metric,
      input.operator ?? old.operator,
      input.threshold ?? old.threshold,
      input.severity ?? old.severity,
      (input.enabled ?? old.enabled) ? 1 : 0,
      (input.createWorkOrder ?? old.createWorkOrder) ? 1 : 0,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'alert_rule.updated',
      id,
      { version: old.version + 1 },
      now
    );
    return getAlertRule(db, userId, id);
  });
}
/** Delete a rule. Its active alert is resolved; alert history keeps a snapshot of the condition. */
export function deleteAlertRule(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number,
  now = Date.now()
) {
  transaction(db, () => {
    const old = getAlertRule(db, userId, id);
    if (old.version !== version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This alert rule changed. Reload before deleting.'
      );
    const stamp = new Date(now).toISOString();
    db.prepare(
      "UPDATE alerts SET status = 'resolved', resolved_at = ?, updated_at = ?, version = version + 1 WHERE rule_id = ? AND user_id = ? AND status != 'resolved'"
    ).run(stamp, stamp, id, userId);
    db.prepare('DELETE FROM alert_rules WHERE id = ? AND user_id = ?').run(
      id,
      userId
    );
    audit(db, userId, 'alert_rule.deleted', id, {}, now);
  });
}

export function getAlert(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM alerts WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return alert(row);
}
export function listAlerts(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof alertFiltersSchema>
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.status === 'active') where.push("status != 'resolved'");
  else if (filters.status) {
    where.push('status = ?');
    args.push(filters.status);
  }
  for (const [column, value] of [
    ['severity', filters.severity],
    ['asset_id', filters.assetId],
  ] as const)
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        'SELECT * FROM alerts WHERE ' +
          clause +
          ' ORDER BY last_seen_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map(alert),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM alerts WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
const alertTransitions: Record<AlertStatus, AlertStatus[]> = {
  open: ['acknowledged', 'resolved'],
  acknowledged: ['open', 'resolved'],
  resolved: [],
};
export function patchAlert(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof alertPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getAlert(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This alert changed. Reload before updating it.'
      );
    if (input.status === old.status) return old;
    if (!alertTransitions[old.status].includes(input.status))
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        'Resolved alerts are closed. A new breach opens a new alert.'
      );
    const stamp = new Date(now).toISOString();
    db.prepare(
      'UPDATE alerts SET status = ?, acknowledged_at = ?, resolved_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.status,
      input.status === 'acknowledged'
        ? stamp
        : input.status === 'open'
          ? null
          : old.acknowledgedAt,
      input.status === 'resolved' ? stamp : null,
      stamp,
      id,
      userId
    );
    audit(
      db,
      userId,
      'alert.' + input.status,
      id,
      { version: old.version + 1 },
      now
    );
    return getAlert(db, userId, id);
  });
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
