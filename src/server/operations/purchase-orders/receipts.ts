import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { purchaseReceiptSchema } from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError, notFound, versionConflict } from '../../errors';
import { getPart, postMovement } from '../inventory';
import {
  getPurchaseOrder,
  type PurchaseOrderStatus,
  quantityText,
} from './queries';

const EPSILON = 1e-9;

/** Decimal quantities drift when summed; receipts this close complete the line. */
const tolerance = (quantity: number) => EPSILON * Math.max(1, quantity);

/**
 * Receive quantities against a placed order: each line is posted to the stock ledger at
 * its ordered unit cost through the ordinary receipt path, so the moving average and the
 * running balance move exactly as for a manual receipt, dated now like one. Over-receipt
 * is refused, and the order version makes a retried receipt fail instead of posting twice.
 */
export function receivePurchaseOrder(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof purchaseReceiptSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const order = getPurchaseOrder(db, userId, id);
    if (order.status === 'draft')
      throw new ApiError(
        409,
        'ORDER_NOT_PLACED',
        `Place ${order.number} with the supplier before receiving against it.`
      );
    if (order.closedAt !== null)
      throw new ApiError(
        409,
        'ORDER_CLOSED',
        `${order.number} is ${order.status}; nothing more can be received.`
      );
    if (order.version !== input.version)
      throw versionConflict(
        order.version,
        `${order.number} changed since this receipt was entered, possibly by the same receipt. Reload it and check what was received before posting again.`
      );
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    const receipts = input.lines.map((item) => {
      const line = byId.get(item.lineId);
      if (!line) throw notFound();
      const total = line.receivedQuantity + item.quantity;
      if (total - line.quantity > tolerance(line.quantity))
        throw new ApiError(
          409,
          'OVER_RECEIPT',
          `Only ${quantityText(line.outstandingQuantity)} ${line.unit} of ${line.sku} remain to be received on ${order.number}.`
        );
      return {
        line,
        quantity: item.quantity,
        received:
          line.quantity - total <= tolerance(line.quantity)
            ? line.quantity
            : total,
      };
    });
    const note = order.number + (input.note ? ': ' + input.note : '');
    for (const receipt of receipts) {
      // Read before the line changes: the part's on-order quantity is part of its state.
      const before = getPart(db, userId, receipt.line.partId);
      db.prepare(
        'UPDATE purchase_order_lines SET received_quantity = ? WHERE id = ? AND user_id = ?'
      ).run(receipt.received, receipt.line.id, userId);
      postMovement(
        db,
        userId,
        before,
        {
          kind: 'receive',
          quantity: receipt.quantity,
          unitCost: receipt.line.unitCost,
          note,
        },
        now
      );
    }
    const complete =
      Number(
        db
          .prepare(
            'SELECT count(*) AS open FROM purchase_order_lines WHERE user_id = ? AND purchase_order_id = ? AND received_quantity < quantity'
          )
          .get(userId, id)!.open
      ) === 0;
    const status: PurchaseOrderStatus = complete
      ? 'received'
      : 'partially_received';
    const stamp = new Date(now).toISOString();
    db.prepare(
      'UPDATE purchase_orders SET status = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(status, complete ? stamp : null, stamp, id, userId);
    audit(
      db,
      userId,
      'purchase_order.received',
      id,
      { number: order.number, lines: receipts.length, status },
      now
    );
    return getPurchaseOrder(db, userId, id);
  });
}
