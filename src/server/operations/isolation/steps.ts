import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { isolationStepSchema, versionSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound, versionConflict } from '../../errors';
import { getPermit } from './permits';
import {
  type IsolationStepName,
  type PermitIsolation,
  recorder,
  STEP_COLUMNS,
} from './records';

/** A permit that can still be worked on, at the version the caller read. */
function inForce(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number
) {
  const found = getPermit(db, userId, id);
  if (found.version !== version)
    throw versionConflict(
      found.version,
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
