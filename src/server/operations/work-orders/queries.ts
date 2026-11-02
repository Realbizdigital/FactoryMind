import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { RiskClass } from '@/lib/criticality';
import {
  orderFiltersSchema,
  paginationSchema,
  type OrderInput,
} from '../../contracts';
import { notFound } from '../../errors';
import { SUBTREE_IDS } from '../assets';
import {
  ORDER_ISOLATION_COLUMNS,
  orderIsolation,
  type OrderIsolation,
} from '../isolation';
import { memberTechnician } from '../technicians';
import { slaFromRow, type WorkOrderSla } from '../sla';

export type OrderPriority = NonNullable<OrderInput['priority']>;
export type WorkOrder = {
  id: string;
  assetId: string | null;
  /** The criticality class of the order's asset as it stands now. */
  assetRiskClass: RiskClass | null;
  title: string;
  description: string;
  priority: string;
  status: string;
  dueAt: string | null;
  maintenanceType: 'corrective' | 'preventive' | 'inspection' | null;
  startedAt: string | null;
  completedAt: string | null;
  scheduleId: string | null;
  /** Set when a usage-based plan opened the order, with the counter value it was due at. */
  meterPlanId: string | null;
  meterDue: number | null;
  /** The work request this order was accepted from. */
  workRequestId: string | null;
  /** The technician responsible for the work, with their name. */
  assigneeId: string | null;
  assigneeName: string | null;
  /** The craft the work needs, by name. */
  craft: string | null;
  /** Planned labour, in hours. */
  estimatedHours: number | null;
  /** The ISO week the work is planned for, such as 2026-W46. */
  scheduledWeek: string | null;
  /** Response and resolution clocks under the workspace's service-level targets. */
  sla: WorkOrderSla;
  /** Whether the work needs a permit to start, and the order's newest permit. */
  isolation: OrderIsolation;
  checklist: { total: number; done: number; requiredOpen: number };
  /** Failure report for corrective work: catalogue codes and production time lost. */
  failure: {
    problemCode: string | null;
    causeCode: string | null;
    remedyCode: string | null;
    downtimeMinutes: number | null;
  };
  version: number;
  createdAt: string;
  updatedAt: string;
};
/** Work-order columns, checklist progress, assignment names and isolation, for queries over `work_orders w`. */
const ORDER_COLUMNS =
  ORDER_ISOLATION_COLUMNS +
  ', w.*, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id) AS checklist_total, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.done_at IS NOT NULL) AS checklist_done, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.required = 1 AND c.done_at IS NULL) AS checklist_required_open, (SELECT coalesce(t.name, u.name) FROM technicians t LEFT JOIN users u ON u.id = t.member_id WHERE t.id = w.assignee_id AND t.user_id = w.user_id) AS assignee_name, (SELECT c.name FROM crafts c WHERE c.id = w.craft_id AND c.user_id = w.user_id) AS craft_name, (SELECT k.risk_class FROM asset_criticality k WHERE k.asset_id = w.asset_id AND k.user_id = w.user_id) AS asset_risk_class';
function order(row: Record<string, unknown>, now: number): WorkOrder {
  return {
    id: String(row.id),
    assetId: row.asset_id === null ? null : String(row.asset_id),
    assetRiskClass:
      row.asset_risk_class == null
        ? null
        : (String(row.asset_risk_class) as RiskClass),
    title: String(row.title),
    description: String(row.description),
    priority: String(row.priority),
    status: String(row.status),
    dueAt: row.due_at === null ? null : String(row.due_at),
    maintenanceType:
      row.maintenance_type === null
        ? null
        : (String(row.maintenance_type) as WorkOrder['maintenanceType']),
    startedAt: row.started_at === null ? null : String(row.started_at),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
    scheduleId: row.schedule_id === null ? null : String(row.schedule_id),
    meterPlanId: row.meter_plan_id == null ? null : String(row.meter_plan_id),
    meterDue: row.meter_due == null ? null : Number(row.meter_due),
    workRequestId:
      row.work_request_id == null ? null : String(row.work_request_id),
    assigneeId: row.assignee_id == null ? null : String(row.assignee_id),
    assigneeName: row.assignee_name == null ? null : String(row.assignee_name),
    craft: row.craft_name == null ? null : String(row.craft_name),
    estimatedHours:
      row.estimated_hours == null ? null : Number(row.estimated_hours),
    scheduledWeek:
      row.scheduled_week == null ? null : String(row.scheduled_week),
    sla: slaFromRow(row, now),
    isolation: orderIsolation(row),
    checklist: {
      total: Number(row.checklist_total ?? 0),
      done: Number(row.checklist_done ?? 0),
      requiredOpen: Number(row.checklist_required_open ?? 0),
    },
    failure: {
      problemCode: row.problem_code == null ? null : String(row.problem_code),
      causeCode: row.cause_code == null ? null : String(row.cause_code),
      remedyCode: row.remedy_code == null ? null : String(row.remedy_code),
      downtimeMinutes:
        row.downtime_minutes == null ? null : Number(row.downtime_minutes),
    },
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
/** A work order, with its service-level clocks as they stand at `now`. */
export function getOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  now = Date.now()
) {
  const row = db
    .prepare(
      'SELECT ' +
        ORDER_COLUMNS +
        ' FROM work_orders w WHERE id = ? AND user_id = ?'
    )
    .get(id, userId);
  if (!row) throw notFound();
  return order(row, now);
}
export function listOrders(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof orderFiltersSchema>,
  now = Date.now()
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  const subtree = filters.includeDescendants === 'true';
  if (subtree && filters.assetId) {
    where.push(`asset_id IN (${SUBTREE_IDS})`);
    args.push(filters.assetId, userId, userId);
  }
  for (const [column, value] of [
    ['status', filters.status],
    ['priority', filters.priority],
    ['asset_id', subtree ? undefined : filters.assetId],
    ['maintenance_type', filters.maintenanceType],
    ['assignee_id', filters.assigneeId],
    ['scheduled_week', filters.scheduledWeek],
  ] as const) {
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
  }
  if (filters.craft) {
    where.push(
      'craft_id IN (SELECT id FROM crafts WHERE user_id = ? AND name = ?)'
    );
    args.push(userId, filters.craft);
  }
  if (filters.riskClass) {
    where.push(
      'asset_id IN (SELECT asset_id FROM asset_criticality WHERE user_id = ? AND risk_class = ?)'
    );
    args.push(userId, filters.riskClass);
  }
  if (filters.dueBefore) {
    where.push('due_at < ?');
    args.push(new Date(filters.dueBefore).toISOString());
  }
  const clause = where.join(' AND ');
  const ordering =
    filters.sort === 'due'
      ? 'due_at IS NULL ASC, due_at ASC, created_at DESC, id DESC'
      : 'created_at DESC, id DESC';
  return {
    items: db
      .prepare(
        'SELECT ' +
          ORDER_COLUMNS +
          ' FROM work_orders w WHERE ' +
          clause +
          ' ORDER BY ' +
          ordering +
          ' LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map((row) => order(row, now)),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM work_orders WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
const PRIORITY_RANK =
  "CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END";
/**
 * The open and in-progress orders assigned to the signed-in person's technician record in
 * this workspace, most urgent first: by priority, then due date (undated last), then age.
 * Work stays listed while their record is inactive, since nobody else has taken it yet.
 */
export function myWork(
  db: DatabaseSync,
  userId: string,
  memberId: string,
  page: z.infer<typeof paginationSchema>,
  now = Date.now()
) {
  const technician = memberTechnician(db, userId, memberId);
  const empty = { items: [], total: 0, limit: page.limit, offset: page.offset };
  if (!technician) return { technician, ...empty };
  const clause =
    "w.user_id = ? AND w.assignee_id = ? AND w.status IN ('open','in_progress')";
  return {
    technician,
    items: db
      .prepare(
        `SELECT ${ORDER_COLUMNS} FROM work_orders w WHERE ${clause} ORDER BY ${PRIORITY_RANK}, w.due_at IS NULL, w.due_at, w.created_at, w.id LIMIT ? OFFSET ?`
      )
      .all(userId, technician.id, page.limit, page.offset)
      .map((row) => order(row, now)),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM work_orders w WHERE ${clause}`)
        .get(userId, technician.id)!.total
    ),
    limit: page.limit,
    offset: page.offset,
  };
}
export const WORK_ORDER_LIMIT = 5000;
export function countOrders(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare('SELECT count(*) AS total FROM work_orders WHERE user_id = ?')
      .get(userId)!.total
  );
}
