import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../audit';
import { getPart, money, type Part, part, PLACED } from './parts';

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
