import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { purchaseOrderFiltersSchema } from '../../contracts';
import { notFound } from '../../errors';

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

export const OPEN = "('draft','ordered','partially_received')";
/**
 * Orders with their line totals. `orders` chooses the orders, with any LIMIT, before
 * their lines are aggregated through purchase_order_lines_order, so a page costs its own
 * lines rather than every line of the account.
 */
const withTotals = (orders: string, direction: 'ASC' | 'DESC' = 'DESC') =>
  `SELECT o.*, count(l.id) AS line_count, coalesce(sum(l.quantity * l.unit_cost), 0) AS total_cost, coalesce(sum(l.received_quantity * l.unit_cost), 0) AS received_cost FROM (${orders}) o LEFT JOIN purchase_order_lines l ON l.user_id = o.user_id AND l.purchase_order_id = o.id GROUP BY o.number ORDER BY o.number ${direction}`;

const money = (value: number) => Math.round(value * 100) / 100;
export const orderNumber = (value: number) =>
  'PO-' + String(value).padStart(6, '0');
const text = (value: unknown) => (value === null ? null : String(value));
export const isoOrNull = (value: string | null) =>
  value === null ? null : new Date(value).toISOString();

export const quantityText = (value: number) =>
  String(Math.round(value * 1e6) / 1e6);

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
