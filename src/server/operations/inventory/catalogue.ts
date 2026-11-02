import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { partPatchSchema, type PartInput } from '../../contracts';
import { ApiError, versionConflict } from '../../errors';
import { transaction } from '../../database';
import { audit } from '../../audit';
import { assertMovementCapacity, recordMovement } from './ledger';
import { getPart, type Part, partCount } from './parts';

export const PART_LIMIT = 5000;

function assertUniqueSku(
  db: DatabaseSync,
  userId: string,
  sku: string,
  except?: string
) {
  const clash = db
    .prepare('SELECT id FROM parts WHERE user_id = ? AND sku = ? AND id != ?')
    .get(userId, sku, except ?? '');
  if (clash)
    throw new ApiError(
      409,
      'DUPLICATE_SKU',
      'Another part already uses this SKU.'
    );
}

/**
 * Insert a part inside the caller's transaction, with its opening balance as a receipt.
 * The caller checks the part limit and, for an opening balance, the ledger limit.
 * Returns the new part's ID.
 */
export function insertPart(
  db: DatabaseSync,
  userId: string,
  input: PartInput,
  now: number,
  metadata: Record<string, string> = {}
) {
  assertUniqueSku(db, userId, input.sku);
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  db.prepare(
    'INSERT INTO parts (id, user_id, sku, name, unit, unit_cost, on_hand, reorder_point, reorder_quantity, location, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, 1, ?, ?)'
  ).run(
    id,
    userId,
    input.sku,
    input.name,
    input.unit,
    input.unitCost,
    input.reorderPoint,
    input.reorderQuantity,
    input.location,
    stamp,
    stamp
  );
  audit(db, userId, 'part.created', id, metadata, now);
  if (input.initialQuantity > 0)
    recordMovement(
      db,
      userId,
      getPart(db, userId, id),
      {
        kind: 'receive',
        quantity: input.initialQuantity,
        unitCost: input.unitCost,
        note: 'Opening balance',
      },
      now
    );
  return id;
}

export function createPart(
  db: DatabaseSync,
  userId: string,
  input: PartInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (partCount(db, userId) >= PART_LIMIT)
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `The account part limit of ${PART_LIMIT} was reached.`
      );
    if (input.initialQuantity > 0) assertMovementCapacity(db, userId);
    return getPart(db, userId, insertPart(db, userId, input, now));
  });
}

export type PartDetails = Pick<
  Part,
  | 'sku'
  | 'name'
  | 'unit'
  | 'unitCost'
  | 'reorderPoint'
  | 'reorderQuantity'
  | 'location'
  | 'active'
>;
/**
 * Write a part's details (never its stock) inside the caller's transaction and audit the
 * change. `old` is the part as read in that transaction; the caller checks a new SKU.
 */
export function writePart(
  db: DatabaseSync,
  userId: string,
  old: Part,
  next: PartDetails,
  now: number,
  metadata: Record<string, string> = {}
) {
  db.prepare(
    'UPDATE parts SET sku = ?, name = ?, unit = ?, unit_cost = ?, reorder_point = ?, reorder_quantity = ?, location = ?, active = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
  ).run(
    next.sku,
    next.name,
    next.unit,
    next.unitCost,
    next.reorderPoint,
    next.reorderQuantity,
    next.location,
    next.active ? 1 : 0,
    new Date(now).toISOString(),
    old.id,
    userId
  );
  audit(
    db,
    userId,
    'part.updated',
    old.id,
    {
      version: old.version + 1,
      revalued: next.unitCost !== old.unitCost,
      ...metadata,
    },
    now
  );
}

export function patchPart(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof partPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getPart(db, userId, id);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'This part changed. Reload before editing.'
      );
    if (input.sku !== undefined) assertUniqueSku(db, userId, input.sku, id);
    writePart(
      db,
      userId,
      old,
      {
        sku: input.sku ?? old.sku,
        name: input.name ?? old.name,
        unit: input.unit ?? old.unit,
        unitCost: input.unitCost ?? old.unitCost,
        reorderPoint: input.reorderPoint ?? old.reorderPoint,
        reorderQuantity: input.reorderQuantity ?? old.reorderQuantity,
        location: input.location ?? old.location,
        active: input.active ?? old.active,
      },
      now
    );
    return getPart(db, userId, id);
  });
}
