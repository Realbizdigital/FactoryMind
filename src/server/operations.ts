import { randomUUID, createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  assetPatchSchema,
  orderPatchSchema,
  telemetrySchema,
  telemetryFiltersSchema,
  type AssetInput,
  type OrderInput,
} from './contracts';
import { ApiError, notFound } from './errors';
import { transaction } from './database';
import { audit } from './audit';
export type Asset = {
  id: string;
  name: string;
  equipmentType: string;
  location: string;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
function asset(row: Record<string, unknown>): Asset {
  return {
    id: String(row.id),
    name: String(row.name),
    equipmentType: String(row.equipment_type),
    location: String(row.location),
    status: String(row.status),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
export function getAsset(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM assets WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return asset(row);
}
export function listAssets(
  db: DatabaseSync,
  userId: string,
  limit: number,
  offset: number
) {
  return {
    items: db
      .prepare(
        'SELECT * FROM assets WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(userId, limit, offset)
      .map(asset),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM assets WHERE user_id = ?')
        .get(userId)!.total
    ),
    limit,
    offset,
  };
}
export function createAsset(
  db: DatabaseSync,
  userId: string,
  input: AssetInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (
      Number(
        db
          .prepare('SELECT count(*) AS total FROM assets WHERE user_id = ?')
          .get(userId)!.total
      ) >= 1000
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'The account asset limit was reached.'
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare('INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)').run(
      id,
      userId,
      input.name,
      input.equipmentType,
      input.location,
      input.status,
      stamp,
      stamp
    );
    audit(db, userId, 'asset.created', id, {}, now);
    return getAsset(db, userId, id);
  });
}
export function patchAsset(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof assetPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getAsset(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This asset changed. Reload before editing.'
      );
    db.prepare(
      'UPDATE assets SET name = ?, equipment_type = ?, location = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.name ?? old.name,
      input.equipmentType ?? old.equipmentType,
      input.location ?? old.location,
      input.status ?? old.status,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(db, userId, 'asset.updated', id, { version: old.version + 1 }, now);
    return getAsset(db, userId, id);
  });
}
export function ingestTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof telemetrySchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const currentAsset = getAsset(db, userId, assetId);
    const canonical = input.samples.map((sample) => ({
      recordedAt: new Date(sample.recordedAt).toISOString(),
      readings: Object.fromEntries(
        Object.entries(sample.readings).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0
        )
      ),
    }));
    const requestHash = createHash('sha256')
      .update(JSON.stringify(canonical))
      .digest('hex');
    if (input.batchId) {
      const existing = db
        .prepare(
          'SELECT request_hash, accepted FROM telemetry_batches WHERE user_id = ? AND asset_id = ? AND batch_id = ?'
        )
        .get(userId, assetId, input.batchId);
      if (existing) {
        if (existing.request_hash !== requestHash)
          throw new ApiError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'This batch ID was already used for different telemetry.'
          );
        return { accepted: Number(existing.accepted), replayed: true };
      }
      if (
        Number(
          db
            .prepare(
              'SELECT count(*) AS total FROM telemetry_batches WHERE user_id = ?'
            )
            .get(userId)!.total
        ) >= 100000
      )
        throw new ApiError(
          409,
          'STORAGE_LIMIT',
          'Telemetry batch retention limit reached. Ask the operator to prune old batches.'
        );
    }
    if (currentAsset.status === 'retired')
      throw new ApiError(
        409,
        'ASSET_RETIRED',
        'Retired assets cannot receive telemetry.'
      );
    if (
      Number(
        db
          .prepare('SELECT count(*) AS total FROM telemetry WHERE user_id = ?')
          .get(userId)!.total
      ) +
        input.samples.length >
      100000
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'Telemetry retention limit reached. Ask the operator to run database pruning.'
      );
    for (const sample of input.samples) {
      const time = Date.parse(sample.recordedAt);
      if (time > now + 300000 || time < now - 366 * 86400000)
        throw new ApiError(
          400,
          'INVALID_TIMESTAMP',
          'Telemetry must be within the past 366 days and no more than five minutes in the future.'
        );
      db.prepare('INSERT INTO telemetry VALUES (?, ?, ?, ?, ?, ?)').run(
        randomUUID(),
        userId,
        assetId,
        new Date(time).toISOString(),
        new Date(now).toISOString(),
        JSON.stringify(sample.readings)
      );
    }
    audit(
      db,
      userId,
      'telemetry.ingested',
      assetId,
      { samples: input.samples.length },
      now
    );
    if (input.batchId)
      db.prepare('INSERT INTO telemetry_batches VALUES (?, ?, ?, ?, ?, ?)').run(
        userId,
        assetId,
        input.batchId,
        requestHash,
        input.samples.length,
        now
      );
    return { accepted: input.samples.length, replayed: false };
  });
}
export function listTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  filters: z.infer<typeof telemetryFiltersSchema>
) {
  getAsset(db, userId, assetId);
  const where = ['user_id = ?', 'asset_id = ?'];
  const args: SQLInputValue[] = [userId, assetId];
  if (filters.since) {
    where.push('recorded_at >= ?');
    args.push(new Date(filters.since).toISOString());
  }
  if (filters.until) {
    where.push('recorded_at <= ?');
    args.push(new Date(filters.until).toISOString());
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        'SELECT * FROM telemetry WHERE ' +
          clause +
          ' ORDER BY recorded_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map((row) => ({
        id: row.id,
        assetId: row.asset_id,
        recordedAt: row.recorded_at,
        receivedAt: row.received_at,
        readings: JSON.parse(String(row.readings_json)),
      })),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM telemetry WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
export type WorkOrder = {
  id: string;
  assetId: string | null;
  title: string;
  description: string;
  priority: string;
  status: string;
  dueAt: string | null;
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
  limit: number,
  offset: number,
  status?: string
) {
  const where = status ? 'user_id = ? AND status = ?' : 'user_id = ?';
  const args: SQLInputValue[] = status ? [userId, status] : [userId];
  return {
    items: db
      .prepare(
        'SELECT * FROM work_orders WHERE ' +
          where +
          ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, limit, offset)
      .map(order),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM work_orders WHERE ' + where)
        .get(...args)!.total
    ),
    limit,
    offset,
  };
}
export function createOrder(
  db: DatabaseSync,
  userId: string,
  input: OrderInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (input.assetId) getAsset(db, userId, input.assetId);
    if (
      Number(
        db
          .prepare(
            'SELECT count(*) AS total FROM work_orders WHERE user_id = ?'
          )
          .get(userId)!.total
      ) >= 5000
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'The work order account limit was reached.'
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO work_orders VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(
      id,
      userId,
      input.assetId || null,
      input.title,
      input.description,
      input.priority,
      'open',
      input.dueAt ? new Date(input.dueAt).toISOString() : null,
      stamp,
      stamp
    );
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
    db.prepare(
      'UPDATE work_orders SET asset_id = ?, title = ?, description = ?, priority = ?, status = ?, due_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.assetId === undefined ? old.assetId : input.assetId,
      input.title ?? old.title,
      input.description ?? old.description,
      input.priority ?? old.priority,
      input.status ?? old.status,
      dueAt,
      new Date(now).toISOString(),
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
export function dashboardSummary(
  db: DatabaseSync,
  userId: string,
  now = Date.now()
) {
  const count = (sql: string, ...values: SQLInputValue[]) =>
    Number(db.prepare(sql).get(...values)!.total);
  return {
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
export function listAudit(
  db: DatabaseSync,
  userId: string,
  limit: number,
  offset: number
) {
  return {
    items: db
      .prepare(
        'SELECT id, event, resource_id, metadata_json, created_at FROM audit_events WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(userId, limit, offset)
      .map((row) => ({
        id: row.id,
        event: row.event,
        resourceId: row.resource_id,
        metadata: JSON.parse(String(row.metadata_json)),
        createdAt: row.created_at,
      })),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM audit_events WHERE user_id = ?')
        .get(userId)!.total
    ),
    limit,
    offset,
  };
}
