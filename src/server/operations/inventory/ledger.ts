import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StockMovement } from '../../contracts';
import { ApiError } from '../../errors';
import { transaction } from '../../database';
import { audit } from '../../audit';
import { clean, getPart, type Part } from './parts';
import { announceReorder } from './stock-levels';

export const PART_TRANSACTION_LIMIT = 200000;

export type MovementKind = 'receive' | 'adjust' | 'issue' | 'return';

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

export function movementCount(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare(
        'SELECT count(*) AS total FROM part_transactions WHERE user_id = ?'
      )
      .get(userId)!.total
  );
}

export function assertMovementCapacity(db: DatabaseSync, userId: string) {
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
export function recordMovement(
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
