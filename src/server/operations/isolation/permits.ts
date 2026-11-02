import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { permitFiltersSchema, permitSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound } from '../../errors';
import { getAsset } from '../assets';
import { getIsolationProcedure } from './procedures';
import {
  permit,
  permitNumber,
  permitRecord,
  recorder,
  SELECT_PERMIT,
} from './records';

/** Permits are kept as records, so each work order and account holds a bounded number. */
export const ORDER_PERMIT_LIMIT = 20;
export const PERMIT_LIMIT = 10000;

export function getPermit(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_PERMIT + ' WHERE m.id = ? AND m.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return permit(db, row);
}

/** Permits newest first, optionally of one status, asset or work order. */
export function listPermits(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof permitFiltersSchema>
) {
  const where = ['m.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  for (const [column, value] of [
    ['m.status', filters.status],
    ['m.asset_id', filters.assetId],
    ['m.work_order_id', filters.workOrderId],
  ] as const)
    if (value) {
      where.push(column + ' = ?');
      args.push(value);
    }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        `${SELECT_PERMIT} WHERE ${clause} ORDER BY m.number DESC LIMIT ? OFFSET ?`
      )
      .all(...args, filters.limit, filters.offset)
      .map((row) => permit(db, row)),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM permits m WHERE ${clause}`)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

/** Every permit of the account, oldest first, without isolation records; bounded by the permit limit. */
export function allPermits(db: DatabaseSync, userId: string) {
  return db
    .prepare(SELECT_PERMIT + ' WHERE m.user_id = ? ORDER BY m.number')
    .all(userId)
    .map(permitRecord);
}

/**
 * Issue a permit for open or in-progress work on an asset with an isolation procedure,
 * copying the procedure's points. A work order has at most one permit in force.
 */
export function issuePermit(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof permitSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const order = db
      .prepare(
        'SELECT status, asset_id FROM work_orders WHERE id = ? AND user_id = ?'
      )
      .get(input.workOrderId, userId);
    if (!order) throw notFound();
    if (order.status !== 'open' && order.status !== 'in_progress')
      throw new ApiError(
        409,
        'ORDER_CLOSED',
        'Reopen this work order before issuing a permit for it.'
      );
    const inForce = db
      .prepare(
        "SELECT number FROM permits WHERE user_id = ? AND work_order_id = ? AND status = 'issued'"
      )
      .get(userId, input.workOrderId);
    if (inForce)
      throw new ApiError(
        409,
        'PERMIT_OPEN',
        `${permitNumber(Number(inForce.number))} is already in force for this work order.`
      );
    const procedure =
      order.asset_id === null
        ? null
        : getIsolationProcedure(db, userId, String(order.asset_id));
    if (!procedure?.points.length)
      throw new ApiError(
        409,
        'NO_ISOLATION_PROCEDURE',
        'Permits are issued for work on an asset with an isolation procedure.'
      );
    const counts = db
      .prepare(
        'SELECT count(*) AS total, coalesce(sum(work_order_id = ?), 0) AS order_total, coalesce(max(number), 0) AS last FROM permits WHERE user_id = ?'
      )
      .get(input.workOrderId, userId)!;
    if (Number(counts.order_total) >= ORDER_PERMIT_LIMIT)
      throw new ApiError(
        409,
        'PERMIT_LIMIT',
        `A work order can have at most ${ORDER_PERMIT_LIMIT} permits.`
      );
    if (Number(counts.total) >= PERMIT_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'The permit account limit was reached.'
      );
    const id = randomUUID();
    const number = Number(counts.last) + 1;
    const stamp = new Date(now).toISOString();
    const riskClass =
      getAsset(db, userId, procedure.assetId).criticality?.riskClass ?? null;
    db.prepare(
      "INSERT INTO permits (id, user_id, number, work_order_id, asset_id, risk_class, procedure_version, status, note, issued_by, closed_by, closed_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, NULL, NULL, 1, ?, ?)"
    ).run(
      id,
      userId,
      number,
      input.workOrderId,
      procedure.assetId,
      riskClass,
      procedure.version,
      input.note,
      recorder(userId),
      stamp,
      stamp
    );
    const insert = db.prepare(
      'INSERT INTO permit_isolations (user_id, permit_id, position, energy_type, location, method, verification) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const point of procedure.points)
      insert.run(
        userId,
        id,
        point.position,
        point.energyType,
        point.location,
        point.method,
        point.verification
      );
    audit(
      db,
      userId,
      'permit.issued',
      id,
      {
        number: permitNumber(number),
        workOrderId: input.workOrderId,
        assetId: procedure.assetId,
        points: procedure.points.length,
        riskClass,
      },
      now
    );
    return getPermit(db, userId, id);
  });
}
