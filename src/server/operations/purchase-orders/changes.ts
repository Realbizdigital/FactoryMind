import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { purchaseOrderPatchSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, versionConflict } from '../../errors';
import { announceReorder, getPart } from '../inventory';
import { orderableLines, writeLines } from './drafts';
import {
  getPurchaseOrder,
  isoOrNull,
  orderNumber,
  type PurchaseOrder,
  type PurchaseOrderStatus,
  quantityText,
} from './queries';

const transitions: Record<PurchaseOrderStatus, PurchaseOrderStatus[]> = {
  draft: ['ordered', 'cancelled'],
  ordered: ['cancelled'],
  partially_received: ['cancelled'],
  received: [],
  cancelled: [],
};
const DRAFT_FIELDS = [
  'supplier',
  'supplierReference',
  'supplierEmail',
  'expectedAt',
  'note',
  'lines',
] as const;

/**
 * Checks before a draft is placed: every part must still be active, and none may already
 * be covered by another placed order. Drafts are not on order, so a draft prepared while
 * a part needed ordering can arrive after another order met that need; placing it would
 * order the part twice. A part counts as covered when its stock is at or below the
 * reorder point but stock plus what is on order is above it.
 */
function assertPlaceable(
  db: DatabaseSync,
  userId: string,
  order: PurchaseOrder
) {
  const lines = db
    .prepare(
      'SELECT l.part_id, p.sku, p.active FROM purchase_order_lines l JOIN parts p ON p.id = l.part_id AND p.user_id = l.user_id WHERE l.user_id = ? AND l.purchase_order_id = ? ORDER BY l.position'
    )
    .all(userId, order.id);
  const inactive = lines.find((line) => Number(line.active) === 0);
  if (inactive)
    throw new ApiError(
      409,
      'PART_INACTIVE',
      `Reactivate ${String(inactive.sku)} or remove it from ${order.number} before placing the order.`
    );
  for (const line of lines) {
    const item = getPart(db, userId, String(line.part_id));
    if (!item.belowReorderPoint || item.reorderNeeded) continue;
    // CROSS JOIN walks the placed open orders (at most the open-order limit), not the
    // part's whole order history.
    const covering = db
      .prepare(
        "SELECT min(o.number) AS number FROM purchase_orders o CROSS JOIN purchase_order_lines l ON l.purchase_order_id = o.id AND l.user_id = o.user_id WHERE o.user_id = ? AND o.status IN ('ordered','partially_received') AND l.part_id = ?"
      )
      .get(userId, item.id)!;
    const other = orderNumber(Number(covering.number));
    throw new ApiError(
      409,
      'ALREADY_ON_ORDER',
      `${item.sku} is already on order: ${other} lifts its stock plus open orders above the reorder point of ${quantityText(item.reorderPoint)}. Remove it from ${order.number}, or cancel ${other}, before placing.`
    );
  }
}

/**
 * Edit a draft, place it (draft to ordered) or cancel it (draft, ordered or partially
 * received). Cancelling keeps what was received in stock and closes the remainder.
 */
export function patchPurchaseOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof purchaseOrderPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getPurchaseOrder(db, userId, id);
    if (old.version !== input.version)
      throw versionConflict(
        old.version,
        'This purchase order changed. Reload before editing.'
      );
    const edited = DRAFT_FIELDS.some((key) => input[key] !== undefined);
    if (edited && old.status !== 'draft')
      throw new ApiError(
        409,
        'ORDER_NOT_DRAFT',
        `Only drafts can be edited, and ${old.number} is ${old.status.replace('_', ' ')}.`
      );
    if (input.status && !transitions[old.status].includes(input.status))
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        `${old.number} is ${old.status.replace('_', ' ')}, so it cannot be ${input.status === 'ordered' ? 'placed' : 'cancelled'}.`
      );
    if (input.lines)
      writeLines(db, userId, id, orderableLines(db, userId, input.lines));
    if (input.status === 'ordered') assertPlaceable(db, userId, old);
    // Read before the order closes, so parts it was covering can be announced afterwards.
    const uncovered =
      input.status === 'cancelled' && old.status !== 'draft'
        ? old.lines
            .filter((line) => line.outstandingQuantity > 0)
            .map((line) => getPart(db, userId, line.partId))
        : [];
    const stamp = new Date(now).toISOString();
    db.prepare(
      'UPDATE purchase_orders SET supplier = ?, supplier_reference = ?, supplier_email = ?, expected_at = ?, note = ?, status = ?, ordered_at = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      input.supplier ?? old.supplier,
      input.supplierReference ?? old.supplierReference,
      input.supplierEmail === undefined
        ? old.supplierEmail
        : input.supplierEmail,
      input.expectedAt === undefined
        ? old.expectedAt
        : isoOrNull(input.expectedAt),
      input.note ?? old.note,
      input.status ?? old.status,
      input.status === 'ordered' ? stamp : old.orderedAt,
      input.status === 'cancelled' ? stamp : old.closedAt,
      stamp,
      id,
      userId
    );
    if (edited)
      audit(
        db,
        userId,
        'purchase_order.updated',
        id,
        { version: old.version + 1, linesReplaced: input.lines !== undefined },
        now
      );
    if (input.status === 'ordered')
      audit(
        db,
        userId,
        'purchase_order.ordered',
        id,
        { number: old.number },
        now
      );
    if (input.status === 'cancelled') {
      audit(
        db,
        userId,
        'purchase_order.cancelled',
        id,
        { number: old.number, closedLines: uncovered.length },
        now
      );
      for (const before of uncovered) announceReorder(db, userId, before, now);
    }
    return getPurchaseOrder(db, userId, id);
  });
}
