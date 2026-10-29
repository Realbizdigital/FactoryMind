import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { assetPatchSchema, type AssetInput } from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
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
