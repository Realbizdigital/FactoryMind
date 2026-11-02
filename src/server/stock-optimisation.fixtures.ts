import { afterEach, beforeEach } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { DEMAND_PERIODS } from '@/lib/stock-optimisation';
import {
  optimisationFiltersSchema,
  orderSchema,
  type PartInput,
} from './contracts';
import {
  bookPart,
  createOrder,
  createPart,
  stockOptimisation,
  type PartOptimisation,
} from './operations';

export const DAY = 86400000;
export const WEEK = 7 * DAY;
export const MONTH = DEMAND_PERIODS.month.days * DAY;

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, closed afterwards. */
export function setupStockOptimisationFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
  });
  afterEach(() => fixture.db.close());
}

/** A part registered `periods` whole months (or weeks) before now, with stock to issue. */
export function part(
  input: Partial<PartInput> & { sku: string },
  periods = 12,
  length = MONTH,
  userId = fixture.alice.id
) {
  return createPart(
    fixture.db,
    userId,
    {
      name: 'Part ' + input.sku,
      unit: 'each',
      unitCost: 10,
      initialQuantity: 10000,
      reorderPoint: 0,
      reorderQuantity: 0,
      location: '',
      ...input,
    },
    fixture.now() - periods * length - DAY
  );
}
/** Issue to a new work order inside period `period` (0 is the latest) before now. */
export function issue(
  partId: string,
  quantity: number,
  period: number,
  length = MONTH,
  userId = fixture.alice.id
) {
  const at = fixture.now() - period * length - DAY;
  const order = createOrder(
    fixture.db,
    userId,
    orderSchema.parse({ title: 'Repair' }),
    at
  );
  bookPart(
    fixture.db,
    userId,
    order.id,
    { partId, quantity, kind: 'issue', note: '' },
    at
  );
  return order.id;
}
/** Demand per period, oldest first, issued one work order per period with demand. */
export function history(partId: string, demand: number[], length = MONTH) {
  demand.forEach((quantity, index) => {
    if (quantity > 0)
      issue(partId, quantity, demand.length - 1 - index, length);
  });
}
export const analyse = (
  query: Record<string, unknown> = {},
  userId = fixture.alice.id
) =>
  stockOptimisation(
    fixture.db,
    userId,
    userId,
    optimisationFiltersSchema.parse({ limit: 100, ...query }),
    fixture.now()
  );
export const item = (report: { items: PartOptimisation[] }, sku: string) =>
  report.items.find((entry) => entry.sku === sku)!;

export const slow = [1, 0, 2, 1, 0, 1, 1, 0, 2, 1, 0, 1];
