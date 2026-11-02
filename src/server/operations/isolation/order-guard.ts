import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../audit';
import { ApiError } from '../../errors';
import { getAsset } from '../assets';
import { getIsolationProcedure } from './procedures';
import {
  APPLIED,
  PENDING,
  type Permit,
  permitNumber,
  type PermitStatus,
  POINTS,
  progress,
  recorder,
} from './records';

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
