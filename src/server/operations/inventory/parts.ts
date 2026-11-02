import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import { partFiltersSchema } from '../../contracts';
import { notFound } from '../../errors';

/** The most one purchase order line takes; a suggestion never asks for more. */
export const ORDER_QUANTITY_LIMIT = 1e9;
/** Quantities and balances within this distance of zero are treated as zero. */
const EPSILON = 1e-9;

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

export const money = (value: number) => Math.round(value * 100) / 100;
export const clean = (value: number) => (Math.abs(value) < EPSILON ? 0 : value);

export const PLACED = "o.status IN ('ordered','partially_received')";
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

export function part(row: Record<string, unknown>): Part {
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

export function partCount(db: DatabaseSync, userId: string) {
  return Number(
    db
      .prepare('SELECT count(*) AS total FROM parts WHERE user_id = ?')
      .get(userId)!.total
  );
}
