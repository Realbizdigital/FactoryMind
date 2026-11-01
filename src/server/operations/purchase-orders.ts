import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  purchaseLinesSchema,
  type PurchaseOrderInput,
  type purchaseOrderFiltersSchema,
  type purchaseOrderPatchSchema,
  type purchaseReceiptSchema,
  type reorderDraftSchema,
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
/** A part that needed ordering but was left out because an open draft already lists it. */
export type DraftedPart = {
  partId: string;
  sku: string;
  purchaseOrderId: string;
  purchaseOrderNumber: string;
};
export type ReorderDraft = PurchaseOrderDetail & { skipped: DraftedPart[] };
type LineInput = { partId: string; quantity: number; unitCost?: number };
type Line = { partId: string; quantity: number; unitCost: number };

const OPEN = "('draft','ordered','partially_received')";
/**
 * Orders with their line totals. `orders` chooses the orders, with any LIMIT, before
 * their lines are aggregated through purchase_order_lines_order, so a page costs its own
 * lines rather than every line of the account.
 */
const withTotals = (orders: string, direction: 'ASC' | 'DESC' = 'DESC') =>
  `SELECT o.*, count(l.id) AS line_count, coalesce(sum(l.quantity * l.unit_cost), 0) AS total_cost, coalesce(sum(l.received_quantity * l.unit_cost), 0) AS received_cost FROM (${orders}) o LEFT JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id GROUP BY o.number ORDER BY o.number ${direction}`;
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
    .prepare(
      withTotals('SELECT * FROM purchase_orders WHERE id = ? AND user_id = ?')
    )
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
        withTotals(
          `SELECT o.* FROM purchase_orders o WHERE ${clause} ORDER BY o.number DESC LIMIT ? OFFSET ?`
        )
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
      withTotals('SELECT * FROM purchase_orders WHERE user_id = ?', 'ASC')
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
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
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
