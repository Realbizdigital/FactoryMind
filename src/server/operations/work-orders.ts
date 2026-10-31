import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  orderPatchSchema,
  orderFiltersSchema,
  type OrderInput,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';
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
  version: number;
  createdAt: string;
  updatedAt: string;
};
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
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
export function getOrder(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM work_orders WHERE id = ? AND user_id = ?')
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
  for (const [column, value] of [
    ['status', filters.status],
    ['priority', filters.priority],
    ['asset_id', filters.assetId],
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
        'SELECT * FROM work_orders WHERE ' +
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
  },
  now: number
) {
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  db.prepare(
    "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, schedule_id, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 1, ?, ?)"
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
    stamp,
    stamp
  );
  return id;
}
export function createOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (input.assetId) getAsset(db, userId, input.assetId);
    if (countOrders(db, userId) >= WORK_ORDER_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'The work order account limit was reached.'
      );
    const id = insertOrder(db, userId, input, now);
    audit(db, userId, 'work_order.created', id, {}, now);
    return getOrder(db, userId, id);
  });
}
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
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This work order changed. Reload before editing.'
      );
    if (input.assetId) getAsset(db, userId, input.assetId);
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
      'UPDATE work_orders SET asset_id = ?, title = ?, description = ?, priority = ?, status = ?, due_at = ?, maintenance_type = ?, started_at = ?, completed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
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
    return getOrder(db, userId, id);
  });
}
