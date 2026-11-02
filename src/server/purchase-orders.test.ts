// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { transaction } from './database';
import {
  OPEN_PURCHASE_ORDER_LIMIT,
  PURCHASE_ORDER_LIMIT,
  PURCHASE_ORDER_LINE_LIMIT,
} from './operations';
import {
  count,
  create,
  data,
  draft,
  events,
  fixture,
  part,
  patch,
  readPart,
  refused,
  send,
  setupPurchaseOrderFixture,
} from './purchase-orders.fixtures';

setupPurchaseOrderFixture();

describe('drafting purchase orders', () => {
  it('numbers orders per account and prices lines at the average cost by default', async () => {
    const bearing = await part({ unitCost: 4, initialQuantity: 10 });
    const oil = await part({
      sku: 'OIL-46',
      name: 'Hydraulic oil',
      unit: 'litre',
      unitCost: 3.5,
    });
    const response = await create(
      [
        { partId: bearing.id, quantity: 20 },
        { partId: oil.id, quantity: 40, unitCost: 3.2 },
      ],
      {
        supplierReference: 'Q-881',
        supplierEmail: 'Sales@Acme.example',
        expectedAt: '2026-11-10T00:00:00+02:00',
        note: 'Deliver to store A',
      }
    );
    expect(response.status).toBe(201);
    const first = (await response.json()).data;
    expect(first).toMatchObject({
      number: 'PO-000001',
      supplier: 'Acme Bearings',
      supplierReference: 'Q-881',
      supplierEmail: 'sales@acme.example',
      status: 'draft',
      expectedAt: '2026-11-09T22:00:00.000Z',
      note: 'Deliver to store A',
      orderedAt: null,
      closedAt: null,
      lineCount: 2,
      totalCost: 208,
      receivedCost: 0,
      version: 1,
    });
    expect(first.lines).toEqual([
      expect.objectContaining({
        partId: bearing.id,
        sku: 'BRG-6204',
        unit: 'each',
        position: 1,
        quantity: 20,
        unitCost: 4,
        receivedQuantity: 0,
        outstandingQuantity: 20,
        lineCost: 80,
      }),
      expect.objectContaining({
        sku: 'OIL-46',
        unit: 'litre',
        position: 2,
        unitCost: 3.2,
        lineCost: 128,
      }),
    ]);
    const second = await draft([{ partId: oil.id, quantity: 1 }]);
    expect(second).toMatchObject({
      number: 'PO-000002',
      supplierReference: '',
      supplierEmail: null,
      expectedAt: null,
      note: '',
    });
    const foreign = await part({}, fixture.bob.cookie);
    expect(
      (
        await data(
          create([{ partId: foreign.id, quantity: 1 }], {}, fixture.bob.cookie)
        )
      ).number
    ).toBe('PO-000001');
    // A draft is not a commitment to the supplier, so nothing is on order yet.
    expect((await readPart(bearing.id)).onOrder).toBe(0);
    expect(count(await events(), 'purchase_order.created')).toBe(2);
  });

  it('validates input and refuses parts that cannot be ordered', async () => {
    const value = await part();
    const line = { partId: value.id, quantity: 1 };
    for (const body of [
      { supplier: 'Acme', lines: [] },
      { supplier: 'Acme', lines: [line, line] },
      { supplier: 'Acme', lines: [{ ...line, quantity: 0 }] },
      { supplier: 'Acme', lines: [{ ...line, unitCost: -1 }] },
      { supplier: 'Acme', lines: [{ ...line, sku: 'X' }] },
      { supplier: 'Acme', lines: [line], supplierEmail: 'not-an-email' },
      { supplier: ' ', lines: [line] },
      { supplier: 'A'.repeat(121), lines: [line] },
      { supplier: 'Acme', lines: [line], note: 'n'.repeat(1001) },
      { supplier: 'Acme', lines: [line], status: 'ordered' },
      {
        supplier: 'Acme',
        lines: Array.from({ length: PURCHASE_ORDER_LINE_LIMIT + 1 }, () => ({
          partId: randomUUID(),
          quantity: 1,
        })),
      },
    ])
      await refused(send('/purchase-orders', body), 400);
    await refused(create([{ partId: randomUUID(), quantity: 1 }]), 404);
    await data(
      send('/parts/' + value.id, { active: false, version: 1 }, 'PATCH')
    );
    const inactive = await refused(create([line]), 409, 'PART_INACTIVE');
    expect(inactive.message).toContain('BRG-6204');
    expect(
      (await data(fixture.request('/purchase-orders'))).total,
      'nothing is stored by refused requests'
    ).toBe(0);
  });
});

describe('purchase order lifecycle', () => {
  it('edits drafts only and moves through the allowed transitions', async () => {
    const filter = await part({ sku: 'FLT-1', name: 'Filter' });
    const belt = await part({ sku: 'BLT-1', name: 'Belt' });
    const order = await draft([{ partId: filter.id, quantity: 5 }]);
    const edited = await data(
      patch(order, {
        supplier: 'Bolt & Co',
        supplierEmail: 'orders@bolt.example',
        note: 'Urgent',
        lines: [{ partId: belt.id, quantity: 3, unitCost: 2 }],
      })
    );
    expect(edited).toMatchObject({
      supplier: 'Bolt & Co',
      supplierEmail: 'orders@bolt.example',
      note: 'Urgent',
      lineCount: 1,
      totalCost: 6,
      version: 2,
    });
    expect(edited.lines).toMatchObject([
      { partId: belt.id, position: 1, quantity: 3 },
    ]);
    expect(
      await refused(patch(order, { note: 'Stale' }), 409, 'VERSION_CONFLICT')
    ).toMatchObject({ currentVersion: 2 });
    await refused(patch(edited, {}), 400);
    await refused(patch(edited, { status: 'received' }), 400);
    const placed = await data(
      patch(edited, { supplierEmail: null, status: 'ordered' })
    );
    expect(placed).toMatchObject({
      status: 'ordered',
      supplierEmail: null,
      orderedAt: new Date(fixture.now()).toISOString(),
      closedAt: null,
      version: 3,
    });
    expect(await readPart(belt.id)).toMatchObject({ onOrder: 3 });
    await refused(patch(placed, { note: 'Later' }), 409, 'ORDER_NOT_DRAFT');
    const again = await refused(
      patch(placed, { status: 'ordered' }),
      409,
      'INVALID_TRANSITION'
    );
    expect(again.message).toBe('PO-000001 is ordered, so it cannot be placed.');
    fixture.advance(60000);
    const cancelled = await data(patch(placed, { status: 'cancelled' }));
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      closedAt: new Date(fixture.now()).toISOString(),
    });
    expect(cancelled.lines[0]).toMatchObject({
      receivedQuantity: 0,
      outstandingQuantity: 0,
    });
    expect(await readPart(belt.id)).toMatchObject({ onOrder: 0 });
    await refused(
      patch(cancelled, { status: 'cancelled' }),
      409,
      'INVALID_TRANSITION'
    );
    const dropped = await data(
      patch(await draft([{ partId: filter.id, quantity: 1 }]), {
        status: 'cancelled',
      })
    );
    expect(dropped).toMatchObject({ number: 'PO-000002', status: 'cancelled' });
    // Numbers are never reused, cancelled orders included.
    expect((await draft([{ partId: filter.id, quantity: 1 }])).number).toBe(
      'PO-000003'
    );
    const recorded = await events();
    for (const event of [
      'purchase_order.updated',
      'purchase_order.ordered',
      'purchase_order.cancelled',
    ])
      expect(recorded).toContain(event);
  });

  it('refuses to place an order for a part deactivated since drafting', async () => {
    const value = await part();
    const order = await draft([{ partId: value.id, quantity: 2 }]);
    await data(
      send('/parts/' + value.id, { active: false, version: 1 }, 'PATCH')
    );
    const refusal = await refused(
      patch(order, { status: 'ordered' }),
      409,
      'PART_INACTIVE'
    );
    expect(refusal.message).toBe(
      'Reactivate BRG-6204 or remove it from PO-000001 before placing the order.'
    );
    expect(
      (await data(fixture.request('/purchase-orders/' + order.id))).status
    ).toBe('draft');
  });
});

describe('purchase order limits', () => {
  it('bounds open and total orders per account', async () => {
    const value = await part({ reorderPoint: 5 });
    const stamp = new Date(fixture.now()).toISOString();
    const insert = (count: number, from: number, status: string) =>
      transaction(fixture.db, () => {
        for (let index = 0; index < count; index += 1)
          fixture.db
            .prepare(
              "INSERT INTO purchase_orders (id, user_id, number, supplier, supplier_reference, status, note, ordered_at, closed_at, created_at, updated_at) VALUES (?, ?, ?, 'Filler', '', ?, '', ?, ?, ?, ?)"
            )
            .run(
              randomUUID(),
              fixture.alice.id,
              from + index,
              status,
              status === 'draft' ? null : stamp,
              status === 'received' ? stamp : null,
              stamp,
              stamp
            );
      });
    insert(OPEN_PURCHASE_ORDER_LIMIT, 1, 'draft');
    const line = [{ partId: value.id, quantity: 1 }];
    await refused(create(line), 409, 'OPEN_ORDER_LIMIT');
    await refused(
      send('/purchase-orders/from-reorder', { supplier: 'Acme' }),
      409,
      'OPEN_ORDER_LIMIT'
    );
    fixture.db
      .prepare(
        "UPDATE purchase_orders SET status = 'received', ordered_at = ?, closed_at = ? WHERE user_id = ?"
      )
      .run(stamp, stamp, fixture.alice.id);
    expect((await data(create(line))).number).toBe(
      'PO-' + String(OPEN_PURCHASE_ORDER_LIMIT + 1).padStart(6, '0')
    );
    insert(
      PURCHASE_ORDER_LIMIT - OPEN_PURCHASE_ORDER_LIMIT - 1,
      OPEN_PURCHASE_ORDER_LIMIT + 2,
      'received'
    );
    await refused(create(line), 409, 'STORAGE_LIMIT');
  });

  it('enforces line invariants in the schema itself', async () => {
    const value = await part();
    const other = await part({ sku: 'OTHER-1' });
    const order = await draft([{ partId: value.id, quantity: 2 }]);
    const line = (position: number, quantity: number, received: number) =>
      fixture.db
        .prepare(
          'INSERT INTO purchase_order_lines (id, user_id, purchase_order_id, part_id, position, quantity, unit_cost, received_quantity) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
        )
        .run(
          randomUUID(),
          fixture.alice.id,
          order.id,
          other.id,
          position,
          quantity,
          received
        );
    expect(() => line(2, 0, 0)).toThrow(/CHECK/);
    expect(() => line(2, 1, 2)).toThrow(/CHECK/);
    expect(() => line(1, 1, 0)).toThrow(/UNIQUE/);
    expect(() =>
      fixture.db
        .prepare("UPDATE purchase_orders SET status = 'received' WHERE id = ?")
        .run(order.id)
    ).toThrow(/CHECK/);
  });
});
