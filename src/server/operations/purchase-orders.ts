import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type {
  PurchaseOrderInput,
  purchaseOrderFiltersSchema,
  purchaseOrderPatchSchema,
  purchaseReceiptSchema,
  reorderDraftSchema,
} from '../contracts';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError, notFound } from '../errors';
import {
  announceReorder,
  getPart,
  partsToReorder,
  postMovement,
} from './inventory';

/**
 * Purchase orders close the spare-parts loop. A draft lists parts, quantities and unit
 * costs; placing it puts the quantities on order, which reorder suggestions count along
 * with the stock on hand; receipts post stock into the ledger at the ordered cost. Orders
 * are never deleted: cancelling closes whatever has not been received.
 */
export const PURCHASE_ORDER_LIMIT = 10000;
export const OPEN_PURCHASE_ORDER_LIMIT = 200;
export const PURCHASE_ORDER_LINE_LIMIT = 200;
const EPSILON = 1e-9;

export type PurchaseOrderStatus =
  'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled';
export type PurchaseOrder = {
  id: string;
  /** Allocated per account in creation order, for example PO-000042. */
  number: string;
  supplier: string;
  supplierReference: string;
  supplierEmail: string | null;
  status: PurchaseOrderStatus;
  expectedAt: string | null;
  note: string;
  orderedAt: string | null;
  /** When the last receipt completed the order, or when it was cancelled. */
  closedAt: string | null;
  lineCount: number;
  totalCost: number;
  receivedCost: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type PurchaseOrderLine = {
  id: string;
  partId: string;
  sku: string;
  name: string;
  unit: string;
  position: number;
  quantity: number;
  unitCost: number;
  receivedQuantity: number;
  /** Still expected from the supplier; zero once the order is received or cancelled. */
  outstandingQuantity: number;
  lineCost: number;
};
export type PurchaseOrderDetail = PurchaseOrder & {
  lines: PurchaseOrderLine[];
};
type LineInput = { partId: string; quantity: number; unitCost?: number };
type Line = { partId: string; quantity: number; unitCost: number };

const OPEN = "('draft','ordered','partially_received')";
const SELECT_ORDER =
  'SELECT o.*, count(l.id) AS line_count, coalesce(sum(l.quantity * l.unit_cost), 0) AS total_cost, coalesce(sum(l.received_quantity * l.unit_cost), 0) AS received_cost FROM purchase_orders o LEFT JOIN purchase_order_lines l ON l.purchase_order_id = o.id AND l.user_id = o.user_id';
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

const money = (value: number) => Math.round(value * 100) / 100;
const orderNumber = (value: number) => 'PO-' + String(value).padStart(6, '0');
const text = (value: unknown) => (value === null ? null : String(value));
const isoOrNull = (value: string | null) =>
  value === null ? null : new Date(value).toISOString();
/** Decimal quantities drift when summed; receipts this close complete the line. */
const tolerance = (quantity: number) => EPSILON * Math.max(1, quantity);
const quantityText = (value: number) => String(Math.round(value * 1e6) / 1e6);

function purchaseOrder(row: Record<string, unknown>): PurchaseOrder {
  return {
    id: String(row.id),
    number: orderNumber(Number(row.number)),
    supplier: String(row.supplier),
    supplierReference: String(row.supplier_reference),
    supplierEmail: text(row.supplier_email),
    status: String(row.status) as PurchaseOrderStatus,
    expectedAt: text(row.expected_at),
    note: String(row.note),
    orderedAt: text(row.ordered_at),
    closedAt: text(row.closed_at),
    lineCount: Number(row.line_count),
    totalCost: money(Number(row.total_cost)),
    receivedCost: money(Number(row.received_cost)),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function orderLines(
  db: DatabaseSync,
  userId: string,
  order: PurchaseOrder
): PurchaseOrderLine[] {
  const expecting = order.closedAt === null;
  return db
    .prepare(
      'SELECT l.*, p.sku, p.name, p.unit FROM purchase_order_lines l JOIN parts p ON p.id = l.part_id AND p.user_id = l.user_id WHERE l.user_id = ? AND l.purchase_order_id = ? ORDER BY l.position'
    )
    .all(userId, order.id)
    .map((row) => {
      const quantity = Number(row.quantity);
      const receivedQuantity = Number(row.received_quantity);
      const unitCost = Number(row.unit_cost);
      return {
        id: String(row.id),
        partId: String(row.part_id),
        sku: String(row.sku),
        name: String(row.name),
        unit: String(row.unit),
        position: Number(row.position),
        quantity,
        unitCost,
        receivedQuantity,
        outstandingQuantity: expecting ? quantity - receivedQuantity : 0,
        lineCost: money(quantity * unitCost),
      };
    });
}

export function getPurchaseOrder(
  db: DatabaseSync,
  userId: string,
  id: string
): PurchaseOrderDetail {
  const row = db
    .prepare(SELECT_ORDER + ' WHERE o.id = ? AND o.user_id = ? GROUP BY o.id')
    .get(id, userId);
  if (!row) throw notFound();
  const order = purchaseOrder(row);
  return { ...order, lines: orderLines(db, userId, order) };
}

export function listPurchaseOrders(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof purchaseOrderFiltersSchema>
) {
  const where = ['o.user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.status === 'open') where.push(`o.status IN ${OPEN}`);
  else if (filters.status) {
    where.push('o.status = ?');
    args.push(filters.status);
  }
  if (filters.search) {
    const pattern = '%' + filters.search.replace(/[\\%_]/g, '\\$&') + '%';
    const number = /^(?:PO-?)?(\d{1,9})$/i.exec(filters.search);
    where.push(
      "(o.supplier LIKE ? ESCAPE '\\' OR o.supplier_reference LIKE ? ESCAPE '\\'" +
        (number ? ' OR o.number = ?)' : ')')
    );
    args.push(pattern, pattern, ...(number ? [Number(number[1])] : []));
  }
  if (filters.partId) {
    where.push(
      'EXISTS (SELECT 1 FROM purchase_order_lines f WHERE f.user_id = o.user_id AND f.purchase_order_id = o.id AND f.part_id = ?)'
    );
    args.push(filters.partId);
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        `${SELECT_ORDER} WHERE ${clause} GROUP BY o.id ORDER BY o.number DESC LIMIT ? OFFSET ?`
      )
      .all(...args, filters.limit, filters.offset)
      .map(purchaseOrder),
    total: Number(
      db
        .prepare(
          `SELECT count(*) AS total FROM purchase_orders o WHERE ${clause}`
        )
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

/** Every order of the account, oldest first; bounded by the account order limit. */
export function allPurchaseOrders(db: DatabaseSync, userId: string) {
  return db
    .prepare(
      SELECT_ORDER + ' WHERE o.user_id = ? GROUP BY o.id ORDER BY o.number'
    )
    .all(userId)
    .map(purchaseOrder);
}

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
function orderableLines(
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

function writeLines(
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
 * Draft one order for the parts that need ordering, each for its suggested quantity (which
 * lifts on hand plus on order above the reorder point) at its current average cost.
 */
export function draftReorderPurchase(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof reorderDraftSchema>,
  now = Date.now()
) {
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
    if (needed.length > PURCHASE_ORDER_LINE_LIMIT)
      throw new ApiError(
        409,
        'LINE_LIMIT',
        `${needed.length} parts need ordering, but an order holds at most ${PURCHASE_ORDER_LINE_LIMIT} lines. Choose the parts with partIds.`
      );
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
      needed.map((item) => ({
        partId: item.id,
        quantity: item.suggestedOrderQuantity,
        unitCost: item.unitCost,
      })),
      'reorder',
      now
    );
    return getPurchaseOrder(db, userId, id);
  });
}

/** Every part on an order must still be active when it is placed. */
function assertOrderable(
  db: DatabaseSync,
  userId: string,
  order: PurchaseOrder
) {
  const inactive = db
    .prepare(
      'SELECT p.sku FROM purchase_order_lines l JOIN parts p ON p.id = l.part_id AND p.user_id = l.user_id WHERE l.user_id = ? AND l.purchase_order_id = ? AND p.active = 0 ORDER BY l.position LIMIT 1'
    )
    .get(userId, order.id);
  if (inactive)
    throw new ApiError(
      409,
      'PART_INACTIVE',
      `Reactivate ${String(inactive.sku)} or remove it from ${order.number} before placing the order.`
    );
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
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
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
    if (input.status === 'ordered') assertOrderable(db, userId, old);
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

/**
 * Receive quantities against a placed order: each line is posted to the stock ledger at
 * its ordered unit cost through the ordinary receipt path, so the moving average and the
 * running balance move exactly as for a manual receipt. Over-receipt is refused.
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
    const receivedAt = new Date(input.receivedAt ?? now).toISOString();
    if (Date.parse(receivedAt) > now + 300000)
      throw new ApiError(
        400,
        'INVALID_TIMESTAMP',
        'Receipts cannot be dated more than five minutes in the future.'
      );
    if (receivedAt < order.orderedAt!)
      throw new ApiError(
        400,
        'INVALID_TIMESTAMP',
        `Receipts cannot be dated before ${order.number} was placed.`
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
    db.prepare(
      'UPDATE purchase_orders SET status = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      status,
      complete ? receivedAt : null,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'purchase_order.received',
      id,
      { number: order.number, lines: receipts.length, status, receivedAt },
      now
    );
    return getPurchaseOrder(db, userId, id);
  });
}
