import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { RiskClass } from '@/lib/criticality';
import type {
  energyTypes,
  isolationProcedurePatchSchema,
  isolationStepSchema,
  permitFiltersSchema,
  permitSchema,
  versionSchema,
} from '../contracts';
import { audit, currentActor } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound } from '../errors';
import { getAsset } from './assets';

/**
 * Energy isolation (lockout/tagout) and permits to work. An asset may carry an isolation
 * procedure: the ordered points where its hazardous energy is isolated, each with how to
 * isolate it and how to prove it is. Work on such an asset runs under a permit issued for
 * its work order, which copies the procedure and records, point by point, who applied,
 * verified and later removed each isolation, and when.
 *
 * The records support a site's lockout/tagout practice; they do not replace physical locks,
 * tags or the people who check them. The schema itself (migrations 23 and 26) refuses to
 * start work that is not isolated, to complete, cancel or move work under a permit in force,
 * and to close or cancel a permit with an isolation still applied, so no code path can skip
 * those checks.
 */
export const ISOLATION_POINT_LIMIT = 30;
/** Permits are kept as records, so each work order and account holds a bounded number. */
export const ORDER_PERMIT_LIMIT = 20;
export const PERMIT_LIMIT = 10000;

export type EnergyType = (typeof energyTypes)[number];
export type IsolationPoint = {
  position: number;
  energyType: EnergyType;
  location: string;
  method: string;
  verification: string;
};
export type IsolationProcedure = {
  assetId: string;
  points: IsolationPoint[];
  /** 0 until a procedure is first saved for the asset. */
  version: number;
  updatedAt: string | null;
};
export type IsolationStepName = 'applied' | 'verified' | 'removed';
export type IsolationStep = {
  /** The person named as having done it. */
  by: string;
  at: string;
  /** The account that recorded it. */
  recordedBy: string;
};
export type PermitIsolation = IsolationPoint &
  Record<IsolationStepName, IsolationStep | null>;
export type PermitStatus = 'issued' | 'closed' | 'cancelled';
export type Permit = {
  id: string;
  /** Allocated per account in issue order, for example PTW-000042. */
  number: string;
  workOrderId: string;
  workOrderTitle: string;
  assetId: string;
  assetName: string;
  /**
   * The asset's criticality class when the permit was issued, kept as part of the record
   * like the points it copied; null for an asset not assessed then.
   */
  riskClass: RiskClass | null;
  /** The version of the asset's procedure the permit copied. */
  procedureVersion: number;
  /** `issued` while in force; `cancelled` when its work order was cancelled. */
  status: PermitStatus;
  note: string;
  issuedAt: string;
  issuedByName: string;
  closedAt: string | null;
  closedByName: string | null;
  isolations: PermitIsolation[];
  /** In force with every point applied and verified and none removed: work may start. */
  isolated: boolean;
  /** No point is applied without having been removed: the permit may close. */
  restored: boolean;
  version: number;
  updatedAt: string;
};

export const permitNumber = (value: number) =>
  'PTW-' + String(value).padStart(6, '0');

/** Who records a step: the member acting in the workspace, or its owner. */
const recorder = (userId: string) => currentActor() ?? userId;

export function getIsolationProcedure(
  db: DatabaseSync,
  userId: string,
  assetId: string
): IsolationProcedure {
  getAsset(db, userId, assetId);
  const row = db
    .prepare(
      'SELECT points_json, version, updated_at FROM isolation_procedures WHERE asset_id = ? AND user_id = ?'
    )
    .get(assetId, userId);
  const points = row
    ? (JSON.parse(String(row.points_json)) as Omit<
        IsolationPoint,
        'position'
      >[])
    : [];
  return {
    assetId,
    points: points.map((point, index) => ({ position: index + 1, ...point })),
    version: row ? Number(row.version) : 0,
    updatedAt: row ? String(row.updated_at) : null,
  };
}

/** The permit in force on an asset, if any, by number. */
function issuedOnAsset(db: DatabaseSync, userId: string, assetId: string) {
  const row = db
    .prepare(
      "SELECT number FROM permits WHERE user_id = ? AND asset_id = ? AND status = 'issued' ORDER BY number LIMIT 1"
    )
    .get(userId, assetId);
  return row ? permitNumber(Number(row.number)) : null;
}

/**
 * Replace an asset's procedure. Permits copy the procedure when issued, and it stays fixed
 * while one is in force, so the points people are working under never change beneath them.
 */
export function patchIsolationProcedure(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof isolationProcedurePatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getIsolationProcedure(db, userId, assetId);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This isolation procedure changed. Reload before editing.'
      );
    const inForce = issuedOnAsset(db, userId, assetId);
    if (inForce)
      throw new ApiError(
        409,
        'PERMIT_OPEN',
        `${inForce} is in force on this asset. Close it before changing the isolation procedure.`
      );
    const points = JSON.stringify(
      input.points.map(({ energyType, location, method, verification }) => ({
        energyType,
        location,
        method,
        verification,
      }))
    );
    const stamp = new Date(now).toISOString();
    if (old.version === 0)
      db.prepare(
        'INSERT INTO isolation_procedures (asset_id, user_id, points_json, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
      ).run(assetId, userId, points, stamp, stamp);
    else
      db.prepare(
        'UPDATE isolation_procedures SET points_json = ?, version = version + 1, updated_at = ? WHERE asset_id = ? AND user_id = ?'
      ).run(points, stamp, assetId, userId);
    audit(
      db,
      userId,
      'isolation_procedure.updated',
      assetId,
      { points: input.points.length, version: old.version + 1 },
      now
    );
    return getIsolationProcedure(db, userId, assetId);
  });
}

/** Counts over the isolation records of a permit `m`, built from fixed SQL only. */
const count = (condition: string) =>
  `(SELECT count(*) FROM permit_isolations i WHERE i.permit_id = m.id AND i.user_id = m.user_id${condition})`;
const POINTS = count('');
const PENDING = count(
  ' AND (i.verified_at IS NULL OR i.removed_at IS NOT NULL)'
);
const APPLIED = count(' AND i.applied_at IS NOT NULL AND i.removed_at IS NULL');
/** Whether a permit row with those counts isolates its asset, and whether it is restored. */
const progress = (row: Record<string, unknown>) => ({
  isolated:
    row.status === 'issued' &&
    Number(row.points) > 0 &&
    Number(row.pending) === 0,
  restored: Number(row.applied) === 0,
});

const SELECT_PERMIT = `SELECT m.*, ${POINTS} AS points, ${PENDING} AS pending, ${APPLIED} AS applied, w.title AS work_order_title, a.name AS asset_name, issuer.name AS issued_by_name, closer.name AS closed_by_name FROM permits m JOIN work_orders w ON w.id = m.work_order_id AND w.user_id = m.user_id JOIN assets a ON a.id = m.asset_id AND a.user_id = m.user_id JOIN users issuer ON issuer.id = m.issued_by LEFT JOIN users closer ON closer.id = m.closed_by`;
const SELECT_ISOLATIONS =
  'SELECT i.*, ua.name AS applied_recorder_name, uv.name AS verified_recorder_name, ur.name AS removed_recorder_name FROM permit_isolations i LEFT JOIN users ua ON ua.id = i.applied_recorder LEFT JOIN users uv ON uv.id = i.verified_recorder LEFT JOIN users ur ON ur.id = i.removed_recorder WHERE i.user_id = ? AND i.permit_id = ? ORDER BY i.position';
/** Fixed column names per step, so no request text ever reaches the SQL. */
const STEP_COLUMNS = {
  applied: { by: 'applied_by', at: 'applied_at', recorder: 'applied_recorder' },
  verified: {
    by: 'verified_by',
    at: 'verified_at',
    recorder: 'verified_recorder',
  },
  removed: { by: 'removed_by', at: 'removed_at', recorder: 'removed_recorder' },
} as const;

function step(
  row: Record<string, unknown>,
  name: IsolationStepName
): IsolationStep | null {
  const columns = STEP_COLUMNS[name];
  if (row[columns.at] === null) return null;
  return {
    by: String(row[columns.by]),
    at: String(row[columns.at]),
    recordedBy: String(row[name + '_recorder_name']),
  };
}

/** One isolation record, from a row with the recorders' names joined. */
export function permitIsolation(row: Record<string, unknown>): PermitIsolation {
  return {
    position: Number(row.position),
    energyType: String(row.energy_type) as EnergyType,
    location: String(row.location),
    method: String(row.method),
    verification: String(row.verification),
    applied: step(row, 'applied'),
    verified: step(row, 'verified'),
    removed: step(row, 'removed'),
  };
}

export type PermitRecord = Omit<Permit, 'isolations'>;
function permitRecord(row: Record<string, unknown>): PermitRecord {
  return {
    id: String(row.id),
    number: permitNumber(Number(row.number)),
    workOrderId: String(row.work_order_id),
    workOrderTitle: String(row.work_order_title),
    assetId: String(row.asset_id),
    assetName: String(row.asset_name),
    riskClass:
      row.risk_class == null ? null : (String(row.risk_class) as RiskClass),
    procedureVersion: Number(row.procedure_version),
    status: String(row.status) as PermitStatus,
    note: String(row.note),
    issuedAt: String(row.created_at),
    issuedByName: String(row.issued_by_name),
    closedAt: row.closed_at === null ? null : String(row.closed_at),
    closedByName:
      row.closed_by_name == null ? null : String(row.closed_by_name),
    ...progress(row),
    version: Number(row.version),
    updatedAt: String(row.updated_at),
  };
}

function permit(db: DatabaseSync, row: Record<string, unknown>): Permit {
  return {
    ...permitRecord(row),
    isolations: db
      .prepare(SELECT_ISOLATIONS)
      .all(String(row.user_id), String(row.id))
      .map(permitIsolation),
  };
}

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

/** A permit that can still be worked on, at the version the caller read. */
function inForce(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number
) {
  const found = getPermit(db, userId, id);
  if (found.version !== version)
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      'This permit changed. Reload before recording.'
    );
  if (found.status !== 'issued')
    throw new ApiError(
      409,
      'PERMIT_CLOSED',
      `${found.number} is ${found.status}. Issue a new permit for further work.`
    );
  return found;
}

const sequence = (message: string) =>
  new ApiError(409, 'ISOLATION_SEQUENCE', message);

/**
 * Isolations are applied in the order of the procedure and removed in reverse, each step
 * once: a point is verified after it is applied and before it is removed.
 */
function assertStep(
  isolations: PermitIsolation[],
  point: PermitIsolation,
  name: IsolationStepName
) {
  const label = `Point ${point.position}`;
  if (point[name]) throw sequence(`${label} was already ${name}.`);
  if (name === 'applied') {
    const skipped = isolations.find(
      (other) => other.position < point.position && !other.applied
    );
    if (skipped)
      throw sequence(
        `Apply point ${skipped.position} first: isolations are applied in the order of the procedure.`
      );
    return;
  }
  if (!point.applied) throw sequence(`${label} is not applied yet.`);
  if (name === 'verified') {
    if (point.removed) throw sequence(`${label} was already removed.`);
    return;
  }
  const later = isolations.find(
    (other) =>
      other.position > point.position && other.applied && !other.removed
  );
  if (later)
    throw sequence(
      `Remove point ${later.position} first: isolations are removed in reverse order.`
    );
}

function touch(db: DatabaseSync, userId: string, id: string, stamp: string) {
  db.prepare(
    'UPDATE permits SET version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(stamp, id, userId);
}

/** Record that a point was applied, verified or removed, by whom and when. */
export function recordIsolationStep(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof isolationStepSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const found = inForce(db, userId, id, input.version);
    const point = found.isolations.find(
      (candidate) => candidate.position === input.position
    );
    if (!point) throw notFound();
    assertStep(found.isolations, point, input.step);
    const columns = STEP_COLUMNS[input.step];
    const stamp = new Date(now).toISOString();
    db.prepare(
      `UPDATE permit_isolations SET ${columns.by} = ?, ${columns.at} = ?, ${columns.recorder} = ? WHERE permit_id = ? AND user_id = ? AND position = ?`
    ).run(input.by, stamp, recorder(userId), id, userId, input.position);
    touch(db, userId, id, stamp);
    // The named person is personal data; the log records the point and the acting account.
    audit(
      db,
      userId,
      'permit.isolation_' + input.step,
      id,
      {
        number: found.number,
        position: point.position,
        energyType: point.energyType,
      },
      now
    );
    return getPermit(db, userId, id);
  });
}

/** Close a permit once every isolation applied under it has been removed. */
export function closePermit(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof versionSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const found = inForce(db, userId, id, input.version);
    const applied = found.isolations.filter(
      (point) => point.applied && !point.removed
    ).length;
    if (applied)
      throw new ApiError(
        409,
        'ISOLATION_APPLIED',
        `${applied} isolation point${applied === 1 ? ' is' : 's are'} still applied on ${found.number}. Record each one removed before closing the permit.`
      );
    const stamp = new Date(now).toISOString();
    db.prepare(
      "UPDATE permits SET status = 'closed', closed_by = ?, closed_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?"
    ).run(recorder(userId), stamp, stamp, id, userId);
    audit(
      db,
      userId,
      'permit.closed',
      id,
      { number: found.number, workOrderId: found.workOrderId },
      now
    );
    return getPermit(db, userId, id);
  });
}

/**
 * A work order's isolation, for queries over `work_orders w`: how many points its asset's
 * procedure has, and its newest permit with the points not yet isolated and still applied.
 */
export const ORDER_ISOLATION_COLUMNS = `(SELECT json_array_length(p.points_json) FROM isolation_procedures p WHERE p.asset_id = w.asset_id AND p.user_id = w.user_id) AS isolation_points, (SELECT json_object('id', m.id, 'number', m.number, 'status', m.status, 'points', ${POINTS}, 'pending', ${PENDING}, 'applied', ${APPLIED}) FROM permits m WHERE m.work_order_id = w.id AND m.user_id = w.user_id ORDER BY m.number DESC LIMIT 1) AS permit_json`;
export type OrderIsolation = {
  /** The asset has an isolation procedure, so starting the work needs an isolated permit. */
  required: boolean;
  /** The order's newest permit, in force or not. */
  permit: Pick<
    Permit,
    'id' | 'number' | 'status' | 'isolated' | 'restored'
  > | null;
};
export function orderIsolation(row: Record<string, unknown>): OrderIsolation {
  const latest =
    row.permit_json == null
      ? null
      : (JSON.parse(String(row.permit_json)) as Record<string, unknown>);
  return {
    required: Number(row.isolation_points ?? 0) > 0,
    permit: latest && {
      id: String(latest.id),
      number: permitNumber(Number(latest.number)),
      status: String(latest.status) as PermitStatus,
      ...progress(latest),
    },
  };
}

/** The permit in force for a work order, with how many of its points are not isolated. */
function orderPermit(db: DatabaseSync, userId: string, orderId: string) {
  const row = db
    .prepare(
      `SELECT m.id, m.number, ${POINTS} AS points, ${PENDING} AS pending, ${APPLIED} AS applied FROM permits m WHERE m.user_id = ? AND m.work_order_id = ? AND m.status = 'issued'`
    )
    .get(userId, orderId);
  return row
    ? {
        id: String(row.id),
        number: permitNumber(Number(row.number)),
        points: Number(row.points),
        pending: Number(row.pending),
        applied: Number(row.applied),
      }
    : null;
}

type OrderState = { status: string; assetId: string | null };
/**
 * Check a change to a work order against its permit, inside the caller's transaction.
 * Work on an asset with an isolation procedure starts, or moves onto such an asset while in
 * progress, only under a permit in force with every point applied and verified. Work under
 * a permit in force is not completed or moved to another asset until the permit is closed.
 */
export function assertPermitAllows(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  from: OrderState,
  to: OrderState
) {
  const permit = orderPermit(db, userId, orderId);
  const moved = to.assetId !== from.assetId;
  if (permit && moved)
    throw new ApiError(
      409,
      'PERMIT_OPEN',
      `Close ${permit.number} before moving this work to another asset.`
    );
  if (permit && to.status === 'completed' && from.status !== 'completed')
    throw new ApiError(
      409,
      'PERMIT_OPEN',
      `Record every isolation removed and close ${permit.number} before completing this work.`
    );
  const starting =
    to.status === 'in_progress' && (from.status !== 'in_progress' || moved);
  if (!starting || to.assetId === null) return;
  const procedure = getIsolationProcedure(db, userId, to.assetId);
  if (!procedure.points.length) return;
  if (!permit)
    throw new ApiError(
      409,
      'PERMIT_REQUIRED',
      `${getAsset(db, userId, to.assetId).name} has an isolation procedure. Issue a permit and record every point applied and verified before starting this work.`
    );
  if (permit.pending)
    throw new ApiError(
      409,
      'ISOLATION_INCOMPLETE',
      `${permit.pending} of ${permit.points} isolation points on ${permit.number} ${permit.pending === 1 ? 'is' : 'are'} not applied and verified.`
    );
}

/**
 * Whether the caller holds the authority that issues and closes permits (assets:write),
 * which ending a permit by cancelling its work needs as well.
 */
export type PermitAuthority = { closesPermits: boolean };

/**
 * End the permit in force on a work order being cancelled, inside the caller's transaction
 * and before the order changes. Cancelling hands the equipment back just as closing does,
 * so it needs the same authority and every applied isolation recorded as removed: otherwise
 * a permit could end with locks on, its procedure unlocked and no way left to record them
 * coming off.
 */
export function cancelOrderPermit(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  authority: PermitAuthority,
  now: number
) {
  const permit = orderPermit(db, userId, orderId);
  if (!permit) return;
  if (permit.applied)
    throw new ApiError(
      409,
      'ISOLATION_APPLIED',
      `${permit.applied} isolation point${permit.applied === 1 ? ' is' : 's are'} still applied on ${permit.number}. Record each one removed before cancelling this work.`
    );
  if (!authority.closesPermits)
    throw new ApiError(
      403,
      'PERMIT_AUTHORITY',
      `Cancelling this work ends ${permit.number}. Ask someone who may close permits to close it or cancel the work.`
    );
  const stamp = new Date(now).toISOString();
  db.prepare(
    "UPDATE permits SET status = 'cancelled', closed_by = ?, closed_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?"
  ).run(recorder(userId), stamp, stamp, permit.id, userId);
  audit(
    db,
    userId,
    'permit.cancelled',
    permit.id,
    { number: permit.number, workOrderId: orderId },
    now
  );
}
