import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  purchaseLinesSchema,
  type PurchaseOrderInput,
  type reorderDraftSchema,
} from '../../contracts';
import { audit } from '../../audit';
import { transaction } from '../../database';
import { ApiError } from '../../errors';
import { getPart, partsToReorder } from '../inventory';
import {
  type DraftedPart,
  getPurchaseOrder,
  isoOrNull,
  OPEN,
  orderNumber,
  type ReorderDraft,
} from './queries';

export const PURCHASE_ORDER_LIMIT = 10000;
export const OPEN_PURCHASE_ORDER_LIMIT = 200;
export const PURCHASE_ORDER_LINE_LIMIT = 200;

type LineInput = { partId: string; quantity: number; unitCost?: number };
type Line = { partId: string; quantity: number; unitCost: number };

function assertCapacity(db: DatabaseSync, userId: string) {
  const row = db
    .prepare(
      `SELECT count(*) AS total, count(*) FILTER (WHERE status IN ${OPEN}) AS open FROM purchase_orders WHERE user_id = ?`
    )
    .get(userId)!;
  if (Number(row.total) >= PURCHASE_ORDER_LIMIT)
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      `The account purchase order limit of ${PURCHASE_ORDER_LIMIT} was reached.`
    );
  if (Number(row.open) >= OPEN_PURCHASE_ORDER_LIMIT)
    throw new ApiError(
      409,
      'OPEN_ORDER_LIMIT',
      `An account can have at most ${OPEN_PURCHASE_ORDER_LIMIT} open purchase orders. Receive or cancel some first.`
    );
}

/** Owned, active parts, priced at their current average cost unless a cost is given. */
export function orderableLines(
  db: DatabaseSync,
  userId: string,
  lines: LineInput[]
): Line[] {
  return lines.map((line) => {
    const item = getPart(db, userId, line.partId);
    if (!item.active)
      throw new ApiError(
        409,
        'PART_INACTIVE',
        `Reactivate ${item.sku} before ordering it.`
      );
    return {
      partId: item.id,
      quantity: line.quantity,
      unitCost: line.unitCost ?? item.unitCost,
    };
  });
}

export function writeLines(
  db: DatabaseSync,
  userId: string,
  orderId: string,
  lines: Line[]
) {
  db.prepare(
    'DELETE FROM purchase_order_lines WHERE user_id = ? AND purchase_order_id = ?'
  ).run(userId, orderId);
  const insert = db.prepare(
    'INSERT INTO purchase_order_lines (id, user_id, purchase_order_id, part_id, position, quantity, unit_cost, received_quantity) VALUES (?, ?, ?, ?, ?, ?, ?, 0)'
  );
  lines.forEach((line, index) =>
    insert.run(
      randomUUID(),
      userId,
      orderId,
      line.partId,
      index + 1,
      line.quantity,
      line.unitCost
    )
  );
}

function insertDraft(
  db: DatabaseSync,
  userId: string,
  header: Omit<PurchaseOrderInput, 'lines'>,
  lines: Line[],
  source: 'manual' | 'reorder',
  now: number
) {
  assertCapacity(db, userId);
  const number = Number(
    db
      .prepare(
        'SELECT coalesce(max(number), 0) + 1 AS next FROM purchase_orders WHERE user_id = ?'
      )
      .get(userId)!.next
  );
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  db.prepare(
    "INSERT INTO purchase_orders (id, user_id, number, supplier, supplier_reference, supplier_email, status, expected_at, note, ordered_at, closed_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, NULL, NULL, 1, ?, ?)"
  ).run(
    id,
    userId,
    number,
    header.supplier,
    header.supplierReference,
    header.supplierEmail,
    isoOrNull(header.expectedAt),
    header.note,
    stamp,
    stamp
  );
  writeLines(db, userId, id, lines);
  audit(
    db,
    userId,
    'purchase_order.created',
    id,
    { number: orderNumber(number), lines: lines.length, source },
    now
  );
  return id;
}

export function createPurchaseOrder(
  db: DatabaseSync,
  userId: string,
  input: PurchaseOrderInput,
  now = Date.now()
) {
  return transaction(db, () => {
    const id = insertDraft(
      db,
      userId,
      input,
      orderableLines(db, userId, input.lines),
      'manual',
      now
    );
    return getPurchaseOrder(db, userId, id);
  });
}

/**
 * The open draft each part is listed on, the oldest when several are. Drafts are not on
 * order, so this is what keeps two reorder drafts from covering the same need. At most
 * the open-order limit of drafts with 200 lines each are read.
 */
function draftedParts(db: DatabaseSync, userId: string) {
  const drafted = new Map<string, { id: string; number: string }>();
  // CROSS JOIN keeps the drafts outermost, reached through the status index.
  const rows = db
    .prepare(
      "SELECT l.part_id, o.id, o.number FROM purchase_orders o CROSS JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id WHERE o.user_id = ? AND o.status = 'draft' ORDER BY o.number DESC"
    )
    .all(userId);
  for (const row of rows)
    drafted.set(String(row.part_id), {
      id: String(row.id),
      number: orderNumber(Number(row.number)),
    });
  return drafted;
}

/**
 * Draft one order for the parts that need ordering, each for its suggested quantity (which
 * lifts on hand plus on order above the reorder point) at its current average cost. Parts
 * already on an open draft are left out and reported in `skipped`, so two planners
 * drafting from the same suggestions do not order the same need twice.
 */
export function draftReorderPurchase(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof reorderDraftSchema>,
  now = Date.now()
): ReorderDraft {
  return transaction(db, () => {
    const candidates = input.partIds
      ? input.partIds.map((id) => getPart(db, userId, id))
      : partsToReorder(db, userId);
    const needed = candidates.filter((item) => item.reorderNeeded);
    if (!needed.length)
      throw new ApiError(
        409,
        'NOTHING_TO_ORDER',
        'Nothing needs ordering: no active part has stock plus open purchase orders at or below its reorder point.'
      );
    const drafted = draftedParts(db, userId);
    const skipped: DraftedPart[] = [];
    const wanted = needed.filter((item) => {
      const draft = drafted.get(item.id);
      if (draft)
        skipped.push({
          partId: item.id,
          sku: item.sku,
          purchaseOrderId: draft.id,
          purchaseOrderNumber: draft.number,
        });
      return !draft;
    });
    if (!wanted.length) {
      const numbers = [
        ...new Set(skipped.map((part) => part.purchaseOrderNumber)),
      ];
      throw new ApiError(
        409,
        'ALREADY_DRAFTED',
        `Every part that needs ordering is already on an open draft (${numbers.slice(0, 5).join(', ')}${numbers.length > 5 ? ' and more' : ''}). Place or cancel those drafts first.`
      );
    }
    if (wanted.length > PURCHASE_ORDER_LINE_LIMIT)
      throw new ApiError(
        409,
        'LINE_LIMIT',
        `${wanted.length} parts need ordering, but an order holds at most ${PURCHASE_ORDER_LINE_LIMIT} lines. Choose the parts with partIds.`
      );
    const lines = wanted.map((item) => ({
      partId: item.id,
      quantity: item.suggestedOrderQuantity,
      unitCost: item.unitCost,
    }));
    // Suggested lines meet the same limits as lines entered by hand.
    purchaseLinesSchema.parse(lines);
    const id = insertDraft(
      db,
      userId,
      {
        supplier: input.supplier,
        supplierReference: '',
        supplierEmail: null,
        expectedAt: null,
        note: '',
      },
      lines,
      'reorder',
      now
    );
    return { ...getPurchaseOrder(db, userId, id), skipped };
  });
}
