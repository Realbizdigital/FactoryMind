import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  laborSchema,
  maintenanceCostFiltersSchema,
  orderPartSchema,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';
import { getPart, postMovement } from './inventory';
import { getOrder } from './work-orders';

export const LABOR_ENTRY_LIMIT = 200000;
const DAY = 86400000;
const EPSILON = 1e-9;
const money = (value: number) => Math.round(value * 100) / 100;

export type LaborEntry = {
  id: string;
  workOrderId: string;
  technician: string;
  performedAt: string;
  hours: number;
  hourlyRate: number;
  cost: number;
  note: string;
  createdAt: string;
};
export type CostTotals = {
  partsCost: number;
  laborHours: number;
  laborCost: number;
  totalCost: number;
};
export type OrderCosts = {
  workOrderId: string;
  parts: {
    partId: string;
    sku: string;
    name: string;
    unit: string;
    quantity: number;
    cost: number;
  }[];
  labor: LaborEntry[];
  totals: CostTotals;
};
export type MaintenanceCostReport = {
  since: string;
  until: string;
  assetId: string | null;
  totals: CostTotals;
  byAsset: (CostTotals & { assetId: string | null; name: string })[];
  byType: (CostTotals & { maintenanceType: string })[];
};

export function laborRow(row: Record<string, unknown>): LaborEntry {
  const hours = Number(row.hours);
  const hourlyRate = Number(row.hourly_rate);
  return {
    id: String(row.id),
    workOrderId: String(row.work_order_id),
    technician: String(row.technician),
    performedAt: String(row.performed_at),
    hours,
    hourlyRate,
    cost: money(hours * hourlyRate),
    note: String(row.note),
    createdAt: String(row.created_at),
  };
}
const totals = (partsCost: number, laborHours: number, laborCost: number) => ({
  partsCost: money(partsCost),
  laborHours: Math.round(laborHours * 100) / 100,
  laborCost: money(laborCost),
  totalCost: money(partsCost + laborCost),
});

function bookableOrder(db: DatabaseSync, userId: string, orderId: string) {
  const order = getOrder(db, userId, orderId);
  if (order.status === 'cancelled')
    throw new ApiError(
      409,
      'ORDER_CANCELLED',
      'Reopen the cancelled work order before booking parts or labor.'
    );
  return order;
}

/** Net quantity and cost of a part already booked to a work order. */
function booked(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  partId: string
) {
  const row = db
    .prepare(
      "SELECT coalesce(sum(-quantity), 0) AS quantity, coalesce(sum(-quantity * unit_cost), 0) AS cost FROM part_transactions WHERE user_id = ? AND work_order_id = ? AND part_id = ? AND kind IN ('issue','return')"
    )
    .get(userId, orderId, partId)!;
  return { quantity: Number(row.quantity), cost: Number(row.cost) };
}

/**
 * Issue a part to a work order at the current average cost, or return unused stock at
 * the average cost it was issued at, so the order's net parts cost stays exact.
 */
export function bookPart(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  input: z.infer<typeof orderPartSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    bookableOrder(db, userId, orderId);
    const current = getPart(db, userId, input.partId);
    if (input.kind === 'issue') {
      if (!current.active)
        throw new ApiError(
          409,
          'PART_INACTIVE',
          'Reactivate this part before issuing it.'
        );
      postMovement(
        db,
        userId,
        current,
        {
          kind: 'issue',
          quantity: -input.quantity,
          unitCost: current.unitCost,
          workOrderId: orderId,
          note: input.note,
        },
        now
      );
    } else {
      const issued = booked(db, userId, orderId, input.partId);
      if (input.quantity > issued.quantity + EPSILON)
        throw new ApiError(
          409,
          'RETURN_EXCEEDS_ISSUED',
          `Only ${issued.quantity} ${current.unit} of ${current.sku} are booked to this work order.`
        );
      postMovement(
        db,
        userId,
        current,
        {
          kind: 'return',
          quantity: input.quantity,
          unitCost: issued.cost / issued.quantity,
          workOrderId: orderId,
          note: input.note,
        },
        now
      );
    }
    return orderCosts(db, userId, orderId);
  });
}

export function addLabor(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  input: z.infer<typeof laborSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    bookableOrder(db, userId, orderId);
    const performedAt = input.performedAt
      ? new Date(input.performedAt).toISOString()
      : new Date(now).toISOString();
    if (Date.parse(performedAt) > now + 300000)
      throw new ApiError(
        400,
        'INVALID_TIMESTAMP',
        'Labor cannot be recorded more than five minutes in the future.'
      );
    if (
      Number(
        db
          .prepare(
            'SELECT count(*) AS total FROM labor_entries WHERE user_id = ?'
          )
          .get(userId)!.total
      ) >= LABOR_ENTRY_LIMIT
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'The account labor entry limit was reached.'
      );
    const id = randomUUID();
    db.prepare(
      'INSERT INTO labor_entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      userId,
      orderId,
      input.technician,
      performedAt,
      input.hours,
      input.hourlyRate,
      input.note,
      new Date(now).toISOString()
    );
    audit(db, userId, 'labor.logged', orderId, { hours: input.hours }, now);
    return orderCosts(db, userId, orderId);
  });
}

export function deleteLabor(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  entryId: string,
  now = Date.now()
) {
  return transaction(db, () => {
    getOrder(db, userId, orderId);
    const removed = db
      .prepare(
        'DELETE FROM labor_entries WHERE id = ? AND user_id = ? AND work_order_id = ?'
      )
      .run(entryId, userId, orderId).changes;
    if (!removed) throw notFound();
    audit(db, userId, 'labor.deleted', orderId, {}, now);
    return orderCosts(db, userId, orderId);
  });
}

export function orderCosts(
  db: DatabaseSync,
  userId: string,
  orderId: string
): OrderCosts {
  getOrder(db, userId, orderId);
  const parts = db
    .prepare(
      "SELECT p.id, p.sku, p.name, p.unit, sum(-t.quantity) AS quantity, sum(-t.quantity * t.unit_cost) AS cost FROM part_transactions t JOIN parts p ON p.id = t.part_id AND p.user_id = t.user_id WHERE t.user_id = ? AND t.work_order_id = ? AND t.kind IN ('issue','return') GROUP BY p.id ORDER BY p.sku, p.id"
    )
    .all(userId, orderId)
    .map((row) => ({
      partId: String(row.id),
      sku: String(row.sku),
      name: String(row.name),
      unit: String(row.unit),
      quantity:
        Math.abs(Number(row.quantity)) < EPSILON ? 0 : Number(row.quantity),
      cost: money(Number(row.cost)),
    }));
  const entries = db
    .prepare(
      'SELECT * FROM labor_entries WHERE user_id = ? AND work_order_id = ? ORDER BY performed_at, created_at, id'
    )
    .all(userId, orderId)
    .map(laborRow);
  return {
    workOrderId: orderId,
    parts,
    labor: entries,
    totals: totals(
      parts.reduce((sum, item) => sum + item.cost, 0),
      entries.reduce((sum, item) => sum + item.hours, 0),
      entries.reduce((sum, item) => sum + item.hours * item.hourlyRate, 0)
    ),
  };
}

/** Cost booked to one asset (null for work on no asset) and maintenance type. */
export type BookedCost = {
  asset: string | null;
  type: string;
  parts: number;
  hours: number;
  labor: number;
};

/**
 * Parts booked (issues net of returns, by movement time) and labor performed (by
 * performedAt) between two inclusive instants, in rows per asset and maintenance type;
 * an asset and type can have one row for parts and one for labor.
 */
export function bookedCosts(
  db: DatabaseSync,
  userId: string,
  first: string,
  last: string,
  assetId?: string
): BookedCost[] {
  const scope = assetId ? ' AND w.asset_id = ?' : '';
  const args = (...values: SQLInputValue[]): SQLInputValue[] =>
    assetId ? [...values, assetId] : values;
  return [
    ...db
      .prepare(
        "SELECT w.asset_id AS asset, coalesce(w.maintenance_type, 'unclassified') AS type, sum(-t.quantity * t.unit_cost) AS amount FROM part_transactions t JOIN work_orders w ON w.id = t.work_order_id AND w.user_id = t.user_id WHERE t.user_id = ? AND t.kind IN ('issue','return') AND t.created_at >= ? AND t.created_at <= ?" +
          scope +
          ' GROUP BY w.asset_id, type'
      )
      .all(...args(userId, first, last))
      .map((row) => ({
        asset: row.asset === null ? null : String(row.asset),
        type: String(row.type),
        parts: Number(row.amount),
        hours: 0,
        labor: 0,
      })),
    ...db
      .prepare(
        "SELECT w.asset_id AS asset, coalesce(w.maintenance_type, 'unclassified') AS type, sum(l.hours) AS hours, sum(l.hours * l.hourly_rate) AS amount FROM labor_entries l JOIN work_orders w ON w.id = l.work_order_id AND w.user_id = l.user_id WHERE l.user_id = ? AND l.performed_at >= ? AND l.performed_at <= ?" +
          scope +
          ' GROUP BY w.asset_id, type'
      )
      .all(...args(userId, first, last))
      .map((row) => ({
        asset: row.asset === null ? null : String(row.asset),
        type: String(row.type),
        parts: 0,
        hours: Number(row.hours),
        labor: Number(row.amount),
      })),
  ];
}

/**
 * Parts cost booked (issues net of returns) and labor performed in a window (default the
 * 90 days before now, at most 366 days), overall, by asset and by maintenance type.
 */
export function maintenanceCosts(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof maintenanceCostFiltersSchema>,
  now = Date.now()
): MaintenanceCostReport {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since ? Date.parse(filters.since) : until - 90 * DAY;
  if (since >= until || until - since > 366 * DAY || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 366 days, ending no more than five minutes in the future.'
    );
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const rows = bookedCosts(db, userId, first, last, filters.assetId);
  const combine = <K>(key: (row: BookedCost) => K) => {
    const groups = new Map<
      K,
      { parts: number; hours: number; labor: number }
    >();
    for (const row of rows) {
      const current = groups.get(key(row)) ?? { parts: 0, hours: 0, labor: 0 };
      current.parts += row.parts;
      current.hours += row.hours;
      current.labor += row.labor;
      groups.set(key(row), current);
    }
    return [...groups].map(([group, value]) => ({
      group,
      ...totals(value.parts, value.hours, value.labor),
    }));
  };
  const names = new Map(
    db
      .prepare('SELECT id, name FROM assets WHERE user_id = ?')
      .all(userId)
      .map((row) => [String(row.id), String(row.name)])
  );
  const everything = combine(() => 'all')[0];
  return {
    since: first,
    until: last,
    assetId: filters.assetId ?? null,
    totals: everything
      ? {
          partsCost: everything.partsCost,
          laborHours: everything.laborHours,
          laborCost: everything.laborCost,
          totalCost: everything.totalCost,
        }
      : totals(0, 0, 0),
    byAsset: combine((row) => row.asset)
      .map(({ group, ...value }) => ({
        assetId: group,
        name: group === null ? 'No specific asset' : (names.get(group) ?? ''),
        ...value,
      }))
      .sort((a, b) => b.totalCost - a.totalCost || a.name.localeCompare(b.name))
      .slice(0, 50),
    byType: combine((row) => row.type)
      .map(({ group, ...value }) => ({ maintenanceType: group, ...value }))
      .sort(
        (a, b) =>
          b.totalCost - a.totalCost ||
          a.maintenanceType.localeCompare(b.maintenanceType)
      ),
  };
}
