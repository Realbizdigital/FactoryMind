import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  partFiltersSchema,
  partPatchSchema,
  type PartInput,
  type StockMovement,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';

export const PART_LIMIT = 5000;
export const PART_TRANSACTION_LIMIT = 200000;
/** Quantities and balances within this distance of zero are treated as zero. */
const EPSILON = 1e-9;

export type MovementKind = 'receive' | 'adjust' | 'issue' | 'return';
export type Part = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  onHand: number;
  reorderPoint: number;
  reorderQuantity: number;
  location: string;
  active: boolean;
  /** Open quantity on placed purchase orders, not yet received or cancelled. */
  onOrder: number;
  /** On hand at or below the reorder point, whatever is on order. */
  belowReorderPoint: boolean;
  /** Below the reorder point and not covered by open purchase orders. */
  reorderNeeded: boolean;
  /** What still needs ordering after subtracting the quantity on order. */
  suggestedOrderQuantity: number;
  stockValue: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type PartTransaction = {
  id: string;
  partId: string;
  workOrderId: string | null;
  kind: MovementKind;
  quantity: number;
  unitCost: number;
  balanceAfter: number;
  note: string;
  createdAt: string;
};

const money = (value: number) => Math.round(value * 100) / 100;
const clean = (value: number) => (Math.abs(value) < EPSILON ? 0 : value);

/** Every part read carries its open quantity on placed purchase orders. */
const SELECT_PART = `SELECT parts.*, (SELECT coalesce(sum(l.quantity - l.received_quantity), 0) FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.purchase_order_id AND o.user_id = l.user_id WHERE l.user_id = parts.user_id AND l.part_id = parts.id AND o.status IN ('ordered','partially_received')) AS on_order FROM parts`;

function part(row: Record<string, unknown>): Part {
  const onHand = Number(row.on_hand);
  const onOrder = clean(Number(row.on_order));
  const reorderPoint = Number(row.reorder_point);
  const reorderQuantity = Number(row.reorder_quantity);
  const active = Number(row.active) === 1;
  const below = active && reorderPoint > 0 && onHand <= reorderPoint;
  const shortfall = below
    ? Math.max(reorderQuantity, reorderPoint - onHand)
    : 0;
  const remaining = clean(shortfall - onOrder);
  return {
    id: String(row.id),
    sku: String(row.sku),
    name: String(row.name),
    unit: String(row.unit),
    unitCost: Number(row.unit_cost),
    onHand,
    reorderPoint,
    reorderQuantity,
    location: String(row.location),
    active,
    onOrder,
    belowReorderPoint: below,
    // Open orders holding what the part needs keep it off the reorder list. With nothing
    // on order a part at its reorder point stays listed even when the shortfall is zero.
    reorderNeeded: below && (onOrder === 0 || remaining > 0),
    suggestedOrderQuantity: Math.max(0, remaining),
    stockValue: money(onHand * Number(row.unit_cost)),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
function movement(row: Record<string, unknown>): PartTransaction {
  return {
    id: String(row.id),
    partId: String(row.part_id),
    workOrderId: row.work_order_id === null ? null : String(row.work_order_id),
    kind: String(row.kind) as MovementKind,
    quantity: Number(row.quantity),
    unitCost: Number(row.unit_cost),
    balanceAfter: Number(row.balance_after),
    note: String(row.note),
    createdAt: String(row.created_at),
  };
}

export function getPart(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare(SELECT_PART + ' WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return part(row);
}

export function listParts(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof partFiltersSchema>
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.search) {
    where.push("(sku LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')");
    const pattern = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
    args.push(pattern, pattern);
  }
  if (filters.active) {
    where.push('active = ?');
    args.push(filters.active === 'true' ? 1 : 0);
  }
  if (filters.lowStock === 'true')
    where.push('active = 1 AND reorder_point > 0 AND on_hand <= reorder_point');
  if (filters.lowStock === 'false')
    where.push(
      'NOT (active = 1 AND reorder_point > 0 AND on_hand <= reorder_point)'
    );
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        SELECT_PART +
          ' WHERE ' +
          clause +
          ' ORDER BY name COLLATE NOCASE, sku, id LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map(part),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM parts WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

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
 * Announce `part.reorder_needed` when a change made a part need ordering that did not
 * before: stock fell to its reorder point, an issue outgrew what is on order, or an order
 * covering it was cancelled. Staying in need does not repeat it. `before` is the part as
 * read before the change, inside the same transaction.
 */
export function announceReorder(
  db: DatabaseSync,
  userId: string,
  before: Part,
  now: number
) {
  const after = getPart(db, userId, before.id);
  if (before.reorderNeeded || !after.reorderNeeded) return;
  audit(
    db,
    userId,
    'part.reorder_needed',
    after.id,
    {
      balance: after.onHand,
      onOrder: after.onOrder,
      reorderPoint: after.reorderPoint,
    },
    now
  );
}

/**
 * Apply one stock movement inside the caller's transaction and record it in the ledger.
 * Receipts and returns blend their cost into the part's moving average; issues and
 * adjustments are valued at the current average. Stock never goes negative.
 */
export function postMovement(
  db: DatabaseSync,
  userId: string,
  current: Part,
  change: {
    kind: MovementKind;
    quantity: number;
    unitCost?: number;
    workOrderId?: string | null;
    note: string;
  },
  now: number
) {
  if (
    Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM part_transactions WHERE user_id = ?'
        )
        .get(userId)!.total
    ) >= PART_TRANSACTION_LIMIT
  )
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      'The account stock movement limit was reached.'
    );
  const balance = clean(current.onHand + change.quantity);
  if (balance < 0)
    throw new ApiError(
      409,
      'INSUFFICIENT_STOCK',
      `Only ${current.onHand} ${current.unit} of ${current.sku} are in stock.`
    );
  const inbound = change.kind === 'receive' || change.kind === 'return';
  const movementCost = change.unitCost ?? current.unitCost;
  const averageCost =
    inbound && balance > 0
      ? (current.onHand * current.unitCost + change.quantity * movementCost) /
        balance
      : current.unitCost;
  const stamp = new Date(now).toISOString();
  db.prepare(
    'UPDATE parts SET on_hand = ?, unit_cost = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
  ).run(balance, averageCost, stamp, current.id, userId);
  const id = randomUUID();
  db.prepare(
    'INSERT INTO part_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    userId,
    current.id,
    change.workOrderId ?? null,
    change.kind,
    change.quantity,
    movementCost,
    balance,
    change.note,
    stamp
  );
  audit(
    db,
    userId,
    'part.' + change.kind,
    current.id,
    { quantity: change.quantity, balance },
    now
  );
  // Only falling stock creates a need. A receipt that completes an order exactly at the
  // reorder point leaves the part listed again, but it was just ordered for: not news.
  if (change.quantity < 0) announceReorder(db, userId, current, now);
  return movement(
    db.prepare('SELECT * FROM part_transactions WHERE id = ?').get(id)!
  );
}

export function createPart(
  db: DatabaseSync,
  userId: string,
  input: PartInput,
  now = Date.now()
) {
  return transaction(db, () => {
    if (
      Number(
        db
          .prepare('SELECT count(*) AS total FROM parts WHERE user_id = ?')
          .get(userId)!.total
      ) >= PART_LIMIT
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `The account part limit of ${PART_LIMIT} was reached.`
      );
    assertUniqueSku(db, userId, input.sku);
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO parts VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, 1, ?, ?)'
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
    audit(db, userId, 'part.created', id, {}, now);
    if (input.initialQuantity > 0)
      postMovement(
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
    return getPart(db, userId, id);
  });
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
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This part changed. Reload before editing.'
      );
    if (input.sku !== undefined) assertUniqueSku(db, userId, input.sku, id);
    db.prepare(
      'UPDATE parts SET sku = ?, name = ?, unit = ?, unit_cost = ?, reorder_point = ?, reorder_quantity = ?, location = ?, active = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.sku ?? old.sku,
      input.name ?? old.name,
      input.unit ?? old.unit,
      input.unitCost ?? old.unitCost,
      input.reorderPoint ?? old.reorderPoint,
      input.reorderQuantity ?? old.reorderQuantity,
      input.location ?? old.location,
      (input.active ?? old.active) ? 1 : 0,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'part.updated',
      id,
      {
        version: old.version + 1,
        revalued:
          input.unitCost !== undefined && input.unitCost !== old.unitCost,
      },
      now
    );
    return getPart(db, userId, id);
  });
}

export function moveStock(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: StockMovement,
  now = Date.now()
) {
  return transaction(db, () => {
    const current = getPart(db, userId, id);
    const recorded = postMovement(
      db,
      userId,
      current,
      input.kind === 'receive'
        ? {
            kind: 'receive',
            quantity: input.quantity,
            unitCost: input.unitCost,
            note: input.note,
          }
        : { kind: 'adjust', quantity: input.quantity, note: input.note },
      now
    );
    return { transaction: recorded, part: getPart(db, userId, id) };
  });
}

export function listPartTransactions(
  db: DatabaseSync,
  userId: string,
  partId: string,
  limit: number,
  offset: number
) {
  getPart(db, userId, partId);
  return {
    items: db
      .prepare(
        'SELECT * FROM part_transactions WHERE user_id = ? AND part_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?'
      )
      .all(userId, partId, limit, offset)
      .map(movement),
    total: Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM part_transactions WHERE user_id = ? AND part_id = ?'
        )
        .get(userId, partId)!.total
    ),
    limit,
    offset,
  };
}

/** Active parts that need ordering, by name; at most the account's part limit. */
export function partsToReorder(db: DatabaseSync, userId: string) {
  return db
    .prepare(
      SELECT_PART +
        ' WHERE user_id = ? AND active = 1 AND reorder_point > 0 AND on_hand <= reorder_point ORDER BY name COLLATE NOCASE, sku, id'
    )
    .all(userId)
    .map(part)
    .filter((item) => item.reorderNeeded);
}

export function inventorySummary(db: DatabaseSync, userId: string) {
  const row = db
    .prepare(
      'SELECT count(*) FILTER (WHERE active = 1 AND reorder_point > 0 AND on_hand <= reorder_point) AS below, coalesce(sum(on_hand * unit_cost), 0) AS value FROM parts WHERE user_id = ?'
    )
    .get(userId)!;
  return {
    belowReorderPoint: Number(row.below),
    toReorder: partsToReorder(db, userId).length,
    stockValue: money(Number(row.value)),
  };
}
