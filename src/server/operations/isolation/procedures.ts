import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { isolationProcedurePatchSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, versionConflict } from '../../errors';
import { getAsset } from '../assets';
import {
  type IsolationPoint,
  type IsolationProcedure,
  issuedOnAsset,
} from './records';

export const ISOLATION_POINT_LIMIT = 30;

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
      throw versionConflict(
        old.version,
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
