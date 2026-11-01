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
export function rule(row: Record<string, unknown>): AlertRule {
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
export function alert(row: Record<string, unknown>): Alert {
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
    const conditionChanged =
      (input.metric !== undefined && input.metric !== old.metric) ||
      (input.operator !== undefined && input.operator !== old.operator) ||
      (input.threshold !== undefined && input.threshold !== old.threshold);
    if (conditionChanged)
      resolveActiveAlert(db, userId, id, now, 'rule_changed');
    return getAlertRule(db, userId, id);
  });
}
/**
 * Close a rule's active alert. Used when the rule's condition changes or the rule is
 * deleted, so later readings are never merged into an alert describing another condition.
 */
function resolveActiveAlert(
  db: DatabaseSync,
  userId: string,
  ruleId: string,
  now: number,
  reason: 'rule_changed' | 'rule_deleted'
) {
  const active = db
    .prepare(
      "SELECT id, version FROM alerts WHERE rule_id = ? AND user_id = ? AND status != 'resolved'"
    )
    .get(ruleId, userId);
  if (!active) return;
  const stamp = new Date(now).toISOString();
  db.prepare(
    "UPDATE alerts SET status = 'resolved', resolved_at = ?, updated_at = ?, version = version + 1 WHERE id = ?"
  ).run(stamp, stamp, String(active.id));
  audit(
    db,
    userId,
    'alert.resolved',
    String(active.id),
    { version: Number(active.version) + 1, reason },
    now
  );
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
    resolveActiveAlert(db, userId, id, now, 'rule_deleted');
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
