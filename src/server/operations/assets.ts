import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { assetPatchSchema, type AssetInput } from '../contracts';
import { ApiError, notFound, versionConflict } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
/** Levels allowed in one tree, e.g. site > area > line > cell > machine > component. */
export const ASSET_MAX_DEPTH = 6;
// Recursive walks stop here even if stored rows were ever corrupted into a loop.
const WALK_LIMIT = 64;
export type Asset = {
  id: string;
  parentId: string | null;
  name: string;
  equipmentType: string;
  location: string;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export function assetFromRow(row: Record<string, unknown>): Asset {
  return {
    id: String(row.id),
    parentId: row.parent_id == null ? null : String(row.parent_id),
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
  return assetFromRow(row);
}
export function listAssets(
  db: DatabaseSync,
  userId: string,
  limit: number,
  offset: number,
  parentId?: string
) {
  const clause = parentId ? 'user_id = ? AND parent_id = ?' : 'user_id = ?';
  const args = parentId ? [userId, parentId] : [userId];
  return {
    items: db
      .prepare(
        `SELECT * FROM assets WHERE ${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
      )
      .all(...args, limit, offset)
      .map(assetFromRow),
    total: Number(
      db
        .prepare(`SELECT count(*) AS total FROM assets WHERE ${clause}`)
        .get(...args)!.total
    ),
    limit,
    offset,
  };
}

/** Ancestors of an asset, from the top of its tree down to its parent. */
export function assetAncestors(db: DatabaseSync, userId: string, id: string) {
  return db
    .prepare(
      `WITH RECURSIVE up(id, parent_id, depth) AS (
         SELECT id, parent_id, 0 FROM assets WHERE id = ? AND user_id = ?
         UNION ALL
         SELECT a.id, a.parent_id, up.depth + 1 FROM assets a JOIN up ON a.id = up.parent_id
         WHERE a.user_id = ? AND up.depth < ${WALK_LIMIT})
       SELECT a.* FROM up JOIN assets a ON a.id = up.id WHERE up.depth > 0 ORDER BY up.depth DESC`
    )
    .all(id, userId, userId)
    .map(assetFromRow);
}

/** SQL selecting the IDs of an asset and every asset below it; binds (id, userId, userId). */
export const SUBTREE_IDS = `WITH RECURSIVE down(id, depth) AS (
    SELECT id, 0 FROM assets WHERE id = ? AND user_id = ?
    UNION ALL
    SELECT a.id, down.depth + 1 FROM assets a JOIN down ON a.parent_id = down.id
    WHERE a.user_id = ? AND down.depth < ${WALK_LIMIT})
  SELECT id FROM down`;

/** Every asset below one, nearest levels first, with its depth below that asset. */
export function assetDescendants(db: DatabaseSync, userId: string, id: string) {
  return db
    .prepare(
      `WITH RECURSIVE down(id, depth) AS (
         SELECT id, 0 FROM assets WHERE id = ? AND user_id = ?
         UNION ALL
         SELECT a.id, down.depth + 1 FROM assets a JOIN down ON a.parent_id = down.id
         WHERE a.user_id = ? AND down.depth < ${WALK_LIMIT})
       SELECT a.*, min(down.depth) AS depth FROM down JOIN assets a ON a.id = down.id
       WHERE down.depth > 0 GROUP BY a.id ORDER BY depth, a.name COLLATE NOCASE, a.id`
    )
    .all(id, userId, userId)
    .map((row) => ({ ...assetFromRow(row), depth: Number(row.depth) }));
}

/**
 * Check that `parentId` can hold `id` (or a new asset when `id` is undefined): it must be
 * owned, must not be the asset or one of its descendants, and the moved subtree must still
 * fit within ASSET_MAX_DEPTH levels.
 */
function checkParent(
  db: DatabaseSync,
  userId: string,
  parentId: string,
  id?: string
) {
  getAsset(db, userId, parentId);
  const below = id ? assetDescendants(db, userId, id) : [];
  if (parentId === id || below.some((entry) => entry.id === parentId))
    throw new ApiError(
      409,
      'ASSET_CYCLE',
      'An asset cannot be placed under itself or one of its descendants.'
    );
  const levels =
    assetAncestors(db, userId, parentId).length +
    2 +
    Math.max(0, ...below.map((entry) => entry.depth));
  if (levels > ASSET_MAX_DEPTH)
    throw new ApiError(
      409,
      'HIERARCHY_TOO_DEEP',
      `Asset trees can have at most ${ASSET_MAX_DEPTH} levels.`
    );
}

const STATUSES = ['active', 'maintenance', 'offline', 'retired'] as const;
/** An asset with its ancestors, everything below it and status counts for that subtree. */
export function assetHierarchy(db: DatabaseSync, userId: string, id: string) {
  const root = getAsset(db, userId, id);
  const descendants = assetDescendants(db, userId, id);
  const subtree = [root, ...descendants];
  return {
    asset: root,
    ancestors: assetAncestors(db, userId, id),
    descendants,
    totals: {
      assets: subtree.length,
      byStatus: Object.fromEntries(
        STATUSES.map((status) => [
          status,
          subtree.filter((entry) => entry.status === status).length,
        ])
      ) as Record<(typeof STATUSES)[number], number>,
    },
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
    if (input.parentId) checkParent(db, userId, input.parentId);
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)'
    ).run(
      id,
      userId,
      input.name,
      input.equipmentType,
      input.location,
      input.status,
      stamp,
      stamp,
      input.parentId ?? null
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
      throw versionConflict(
        old.version,
        'This asset changed. Reload before editing.'
      );
    if (input.parentId) checkParent(db, userId, input.parentId, id);
    const parentId =
      input.parentId === undefined ? old.parentId : input.parentId;
    db.prepare(
      'UPDATE assets SET name = ?, equipment_type = ?, location = ?, status = ?, parent_id = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.name ?? old.name,
      input.equipmentType ?? old.equipmentType,
      input.location ?? old.location,
      input.status ?? old.status,
      parentId,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'asset.updated',
      id,
      {
        version: old.version + 1,
        ...(parentId !== old.parentId ? { moved: true } : {}),
      },
      now
    );
    return getAsset(db, userId, id);
  });
}
