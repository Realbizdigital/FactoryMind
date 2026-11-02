import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { craftCreateSchema, craftPatchSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound, versionConflict } from '../../errors';

export const CRAFT_LIMIT = 50;

export type Craft = {
  id: string;
  name: string;
  active: boolean;
  /** Active technicians who hold the craft. */
  technicians: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

const SELECT_CRAFT =
  'SELECT c.*, (SELECT count(*) FROM technician_crafts tc JOIN technicians t ON t.id = tc.technician_id AND t.user_id = tc.user_id WHERE tc.user_id = c.user_id AND tc.craft_id = c.id AND t.active = 1) AS technician_count FROM crafts c';
export function craft(row: Record<string, unknown>): Craft {
  return {
    id: String(row.id),
    name: String(row.name),
    active: Number(row.active) === 1,
    technicians: Number(row.technician_count),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listCrafts(db: DatabaseSync, userId: string) {
  return {
    items: db
      .prepare(SELECT_CRAFT + ' WHERE c.user_id = ? ORDER BY c.name, c.id')
      .all(userId)
      .map(craft),
  };
}

export function getCraft(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_CRAFT + ' WHERE c.id = ? AND c.user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return craft(row);
}

/**
 * The craft a name refers to, ignoring case. Only crafts in `held` (already recorded where
 * the name is being set) may be retired: a retired craft stays where it was used.
 */
export function craftId(
  db: DatabaseSync,
  userId: string,
  name: string,
  held: ReadonlySet<string> = new Set()
) {
  const row = db
    .prepare('SELECT id, active FROM crafts WHERE user_id = ? AND name = ?')
    .get(userId, name);
  if (!row || (Number(row.active) !== 1 && !held.has(String(row.id))))
    throw new ApiError(
      400,
      'UNKNOWN_CRAFT',
      `${name} is not an active craft in this workspace.`
    );
  return String(row.id);
}

/**
 * The craft a write leaves on a record that stores `current`: undefined keeps it, null
 * clears it, and a name must be an active craft unless it is the one already there.
 */
export function nextCraftId(
  db: DatabaseSync,
  userId: string,
  name: string | null | undefined,
  current: string | null
) {
  if (name === undefined) return current;
  if (name === null) return null;
  return craftId(db, userId, name, new Set(current === null ? [] : [current]));
}

function assertCraftNameFree(
  db: DatabaseSync,
  userId: string,
  name: string,
  except: string | null = null
) {
  const row = db
    .prepare('SELECT id FROM crafts WHERE user_id = ? AND name = ?')
    .get(userId, name);
  if (row && String(row.id) !== except)
    throw new ApiError(409, 'CRAFT_EXISTS', `${name} is already a craft.`);
}

export function createCraft(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof craftCreateSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    assertCraftNameFree(db, userId, input.name);
    const count = Number(
      db
        .prepare('SELECT count(*) AS total FROM crafts WHERE user_id = ?')
        .get(userId)!.total
    );
    if (count >= CRAFT_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `A workspace can define at most ${CRAFT_LIMIT} crafts.`
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO crafts (id, user_id, name, active, version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)'
    ).run(id, userId, input.name, stamp, stamp);
    audit(db, userId, 'craft.created', id, { name: input.name }, now);
    return getCraft(db, userId, id);
  });
}

/** Rename or retire a craft. Renames follow every work order and technician that holds it. */
export function patchCraft(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof craftPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getCraft(db, userId, id);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'This craft changed. Reload before editing.'
      );
    if (input.name !== undefined)
      assertCraftNameFree(db, userId, input.name, id);
    const name = input.name ?? old.name;
    const active = input.active ?? old.active;
    db.prepare(
      'UPDATE crafts SET name = ?, active = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(name, active ? 1 : 0, new Date(now).toISOString(), id, userId);
    audit(
      db,
      userId,
      'craft.updated',
      id,
      { name, active, version: old.version + 1 },
      now
    );
    return getCraft(db, userId, id);
  });
}
