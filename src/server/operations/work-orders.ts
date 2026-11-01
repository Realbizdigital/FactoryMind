import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  orderPatchSchema,
  orderFiltersSchema,
  type OrderInput,
} from '../contracts';
import { ApiError, notFound, versionConflict } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset, SUBTREE_IDS } from './assets';
import { assertFailureCodes } from './failures';
export type WorkOrder = {
  id: string;
  assetId: string | null;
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
/** Work-order columns plus checklist progress, for queries over `work_orders w`. */
const ORDER_COLUMNS =
  'w.*, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id) AS checklist_total, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.done_at IS NOT NULL) AS checklist_done, (SELECT count(*) FROM work_order_checklist c WHERE c.work_order_id = w.id AND c.required = 1 AND c.done_at IS NULL) AS checklist_required_open';
function order(row: Record<string, unknown>): WorkOrder {
  return {
    id: String(row.id),
    assetId: row.asset_id === null ? null : String(row.asset_id),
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
export function getOrder(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(
      'SELECT ' +
        ORDER_COLUMNS +
        ' FROM work_orders w WHERE id = ? AND user_id = ?'
    )
    .get(id, userId);
  if (!row) throw notFound();
  return order(row);
}
export function listOrders(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof orderFiltersSchema>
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
  ] as const) {
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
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
      .map(order),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM work_orders WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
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
/** Insert an open work order inside the caller's transaction. Ownership and limits are the caller's responsibility. */
export function insertOrder(
  db: DatabaseSync,
  userId: string,
  input: Pick<OrderInput, 'title' | 'description' | 'priority'> & {
    assetId?: string | null;
    dueAt?: string | null;
    maintenanceType?: OrderInput['maintenanceType'];
    scheduleId?: string | null;
    problemCode?: string | null;
    causeCode?: string | null;
    remedyCode?: string | null;
    downtimeMinutes?: number | null;
    workRequestId?: string | null;
  },
  now: number
) {
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  db.prepare(
    "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, schedule_id, problem_code, cause_code, remedy_code, downtime_minutes, work_request_id, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
  ).run(
    id,
    userId,
    input.assetId || null,
    input.title,
    input.description,
    input.priority,
    input.dueAt ? new Date(input.dueAt).toISOString() : null,
    input.maintenanceType ?? null,
    input.scheduleId ?? null,
    input.problemCode ?? null,
    input.causeCode ?? null,
    input.remedyCode ?? null,
    input.downtimeMinutes ?? null,
    input.workRequestId ?? null,
    stamp,
    stamp
  );
  return id;
}
/** Validate, insert and audit a new work order inside the caller's transaction. */
export function openOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput & { workRequestId?: string },
  now: number
) {
  if (input.assetId) getAsset(db, userId, input.assetId);
  assertFailureCodes(db, userId, {
    problem: input.problemCode,
    cause: input.causeCode,
    remedy: input.remedyCode,
  });
  if (countOrders(db, userId) >= WORK_ORDER_LIMIT)
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      'The work order account limit was reached.'
    );
  const id = insertOrder(db, userId, input, now);
  audit(db, userId, 'work_order.created', id, {}, now);
  return id;
}
export function createOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput,
  now = Date.now()
) {
  return transaction(db, () =>
    getOrder(db, userId, openOrder(db, userId, input, now))
  );
}
/** PATCH semantics: undefined keeps the stored value, null clears it. */
const keep = <T>(next: T | null | undefined, current: T | null) =>
  next === undefined ? current : next;
const transitions: Record<string, string[]> = {
  open: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: ['open'],
  cancelled: ['open'],
};
export function patchOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof orderPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getOrder(db, userId, id);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'This work order changed. Reload before editing.'
      );
    if (input.assetId) getAsset(db, userId, input.assetId);
    // Only new codes must be active: a code retired later stays on the orders that use it.
    const fresh = (next: string | null | undefined, stored: string | null) =>
      next === stored ? undefined : next;
    assertFailureCodes(db, userId, {
      problem: fresh(input.problemCode, old.failure.problemCode),
      cause: fresh(input.causeCode, old.failure.causeCode),
      remedy: fresh(input.remedyCode, old.failure.remedyCode),
    });
    if (
      input.status &&
      input.status !== old.status &&
      !transitions[old.status].includes(input.status)
    )
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        'This work order status transition is not allowed.'
      );
    if (
      input.status === 'completed' &&
      old.status !== 'completed' &&
      old.checklist.requiredOpen > 0
    )
      throw new ApiError(
        409,
        'CHECKLIST_INCOMPLETE',
        `${old.checklist.requiredOpen} required checklist item${old.checklist.requiredOpen === 1 ? ' is' : 's are'} not done.`
      );
    const dueAt =
      input.dueAt === undefined
        ? old.dueAt
        : input.dueAt
          ? new Date(input.dueAt).toISOString()
          : null;
    const status = input.status ?? old.status;
    const stamp = new Date(now).toISOString();
    // Lifecycle times: starting records startedAt, completing records completedAt,
    // reopening clears both so repair-time metrics only count finished work.
    const changed = status !== old.status;
    const startedAt =
      changed && status === 'in_progress'
        ? stamp
        : changed && status === 'open'
          ? null
          : old.startedAt;
    const completedAt =
      changed && status === 'completed'
        ? stamp
        : changed
          ? null
          : old.completedAt;
    db.prepare(
      'UPDATE work_orders SET asset_id = ?, title = ?, description = ?, priority = ?, status = ?, due_at = ?, maintenance_type = ?, started_at = ?, completed_at = ?, problem_code = ?, cause_code = ?, remedy_code = ?, downtime_minutes = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.assetId === undefined ? old.assetId : input.assetId,
      input.title ?? old.title,
      input.description ?? old.description,
      input.priority ?? old.priority,
      status,
      dueAt,
      input.maintenanceType === undefined
        ? old.maintenanceType
        : input.maintenanceType,
      startedAt,
      completedAt,
      keep(input.problemCode, old.failure.problemCode),
      keep(input.causeCode, old.failure.causeCode),
      keep(input.remedyCode, old.failure.remedyCode),
      keep(input.downtimeMinutes, old.failure.downtimeMinutes),
      stamp,
      id,
      userId
    );
    audit(
      db,
      userId,
      'work_order.updated',
      id,
      { version: old.version + 1, status: input.status ?? old.status },
      now
    );
    if (input.status === 'completed' && old.status !== 'completed')
      audit(db, userId, 'work_order.completed', id, {}, now);
    return getOrder(db, userId, id);
  });
}
