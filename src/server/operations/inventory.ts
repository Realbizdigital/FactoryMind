import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  partFiltersSchema,
  partPatchSchema,
  type PartInput,
  type StockMovement,
} from '../contracts';
import { ApiError, notFound, versionConflict } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';

export const PART_LIMIT = 5000;
export const PART_TRANSACTION_LIMIT = 200000;
/** The most one purchase order line takes; a suggestion never asks for more. */
export const ORDER_QUANTITY_LIMIT = 1e9;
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
  /** On hand plus on order at or below the reorder point. */
  reorderNeeded: boolean;
  /** Enough to lift on hand plus on order above the reorder point; 0 when not needed. */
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

const PLACED = "o.status IN ('ordered','partially_received')";
/**
 * Every part read carries its open quantity on placed purchase orders. CROSS JOIN starts
 * from those orders (at most the open-order limit) and probes each for the part, so the
 * cost does not grow with the part's order history.
 */
const SELECT_PART = `SELECT parts.*, (SELECT coalesce(sum(l.quantity - l.received_quantity), 0) FROM purchase_orders o CROSS JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id WHERE o.user_id = parts.user_id AND ${PLACED} AND l.part_id = parts.id) AS on_order FROM parts`;

/**
 * The reorder rule. An active part with a reorder point above zero needs ordering when its
 * inventory position, stock plus what is on order, is at or below the reorder point. The
 * suggestion lifts the position above it: whole reorder quantities when one is set,
 * otherwise the gap plus one unit. Ordering exactly the gap would land on the reorder
 * point and flag the part again the moment the delivery arrives.
 */
export function reorderState(part: {
  active: boolean;
  onHand: number;
  onOrder: number;
  reorderPoint: number;
  reorderQuantity: number;
}) {
  const { reorderPoint, reorderQuantity } = part;
  const position = part.onHand + part.onOrder;
  const reorderNeeded =
    part.active && reorderPoint > 0 && position <= reorderPoint;
  const gap = reorderPoint - position;
  // EPSILON keeps a gap of whole decimal multiples (1.2 / 0.4 = 2.9999999999999996) from
  // rounding down to one multiple too few, which would land on the reorder point again.
  // The cap keeps the suggestion orderable, and finite for reorder quantities stored
  // before the 0.001 minimum.
  const suggestedOrderQuantity = !reorderNeeded
    ? 0
    : Math.min(
        ORDER_QUANTITY_LIMIT,
        reorderQuantity > 0
          ? reorderQuantity * (Math.floor(gap / reorderQuantity + EPSILON) + 1)
          : gap + 1
      );
  return { reorderNeeded, suggestedOrderQuantity };
}

function part(row: Record<string, unknown>): Part {
  const onHand = Number(row.on_hand);
  const onOrder = clean(Number(row.on_order));
  const reorderPoint = Number(row.reorder_point);
  const reorderQuantity = Number(row.reorder_quantity);
  const active = Number(row.active) === 1;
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
    belowReorderPoint: active && reorderPoint > 0 && onHand <= reorderPoint,
    ...reorderState({
      active,
      onHand,
      onOrder,
      reorderPoint,
      reorderQuantity,
    }),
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
 * before: stock fell, or a cancelled order took its quantity off order, so that on hand
 * plus on order reached the reorder point. Staying in need does not repeat it. `before`
 * is the part as read before the change, inside the same transaction.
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

export function movementCount(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare(
        'SELECT count(*) AS total FROM part_transactions WHERE user_id = ?'
      )
      .get(userId)!.total
  );
}

function assertMovementCapacity(db: DatabaseSync, userId: string) {
  if (movementCount(db, userId) >= PART_TRANSACTION_LIMIT)
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      'The account stock movement limit was reached.'
    );
}

type Movement = {
  kind: MovementKind;
  quantity: number;
  unitCost?: number;
  workOrderId?: string | null;
  note: string;
};

/**
 * Apply one stock movement inside the caller's transaction and record it in the ledger.
 * Receipts and returns blend their cost into the part's moving average; issues and
 * adjustments are valued at the current average. Stock never goes negative.
 */
export function postMovement(
  db: DatabaseSync,
  userId: string,
  current: Part,
  change: Movement,
  now: number
) {
  assertMovementCapacity(db, userId);
  return recordMovement(db, userId, current, change, now);
}

/** postMovement without the ledger limit, for callers that checked it for a batch. */
function recordMovement(
  db: DatabaseSync,
  userId: string,
  current: Part,
  change: Movement,
  now: number
) {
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
  // Only falling stock creates a need. Receipts never announce one: a purchase-order
  // receipt only moves quantity from on order to on hand, and any other receipt adds.
  if (change.quantity < 0) announceReorder(db, userId, current, now);
  return movement(
    db.prepare('SELECT * FROM part_transactions WHERE id = ?').get(id)!
  );
}

export function partCount(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare('SELECT count(*) AS total FROM parts WHERE user_id = ?')
      .get(userId)!.total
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

/**
 * Parts from rows of the parts table, with their open quantities on placed orders
 * totalled once from those orders' lines (at most the open-order limit times 200)
 * rather than per part.
 */
function withOpenQuantities(
  db: DatabaseSync,
  userId: string,
  rows: Record<string, unknown>[]
) {
  const onOrder = new Map(
    db
      .prepare(
        `SELECT l.part_id, sum(l.quantity - l.received_quantity) AS quantity FROM purchase_orders o CROSS JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id WHERE o.user_id = ? AND ${PLACED} GROUP BY l.part_id`
      )
      .all(userId)
      .map((row) => [String(row.part_id), Number(row.quantity)])
  );
  return rows.map((row) =>
    part({ ...row, on_order: onOrder.get(String(row.id)) ?? 0 })
  );
}

/**
 * Active parts that need ordering, by name; at most the account's part limit. What is on
 * order only adds to stock, so they are all at or below the reorder point on the shelf.
 */
export function partsToReorder(db: DatabaseSync, userId: string) {
  return withOpenQuantities(
    db,
    userId,
    db
      .prepare(
        'SELECT * FROM parts WHERE user_id = ? AND active = 1 AND reorder_point > 0 AND on_hand <= reorder_point ORDER BY name COLLATE NOCASE, sku, id'
      )
      .all(userId)
  ).filter((item) => item.reorderNeeded);
}

/** Every active part, by SKU, with what is on order; at most the account's part limit. */
export function activeParts(db: DatabaseSync, userId: string) {
  return withOpenQuantities(
    db,
    userId,
    db
      .prepare(
        'SELECT * FROM parts WHERE user_id = ? AND active = 1 ORDER BY sku, id'
      )
      .all(userId)
  );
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
