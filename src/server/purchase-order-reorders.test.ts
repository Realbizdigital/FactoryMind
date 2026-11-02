// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { transaction } from './database';
import { PURCHASE_ORDER_LINE_LIMIT } from './operations';
import {
  adjust,
  count,
  data,
  draft,
  events,
  fixture,
  ordered,
  part,
  patch,
  place,
  readPart,
  receive,
  refused,
  send,
  setupPurchaseOrderFixture,
} from './purchase-orders.fixtures';

setupPurchaseOrderFixture();

describe('on-order quantities', () => {
  it('count toward suggestions, the summary and reorder events', async () => {
    const value = await part({
      unitCost: 5,
      initialQuantity: 12,
      reorderPoint: 10,
      reorderQuantity: 4,
    });
    const inventory = async () =>
      (await data(fixture.request('/summary'))).inventory;
    await adjust(value.id, -11);
    expect(await readPart(value.id)).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 12,
    });
    expect(await inventory()).toMatchObject({
      belowReorderPoint: 1,
      toReorder: 1,
    });
    await ordered(value.id, 5);
    expect(await readPart(value.id)).toMatchObject({
      onOrder: 5,
      reorderNeeded: true,
      suggestedOrderQuantity: 8,
    });
    // Short of the suggestion, but it lifts stock plus orders above the reorder point.
    await ordered(value.id, 5);
    await draft([{ partId: value.id, quantity: 100 }]);
    expect(await readPart(value.id)).toMatchObject({
      onOrder: 10,
      belowReorderPoint: true,
      reorderNeeded: false,
      suggestedOrderQuantity: 0,
    });
    expect(await inventory()).toMatchObject({
      belowReorderPoint: 1,
      toReorder: 0,
    });
    // Low stock remains a statement about the shelf, whatever is on order.
    expect(
      (await data(fixture.request('/parts?lowStock=true'))).items
    ).toHaveLength(1);
    expect(count(await events(), 'part.reorder_needed')).toBe(1);
    // The need outgrows what is on order: announced again.
    await adjust(value.id, -1);
    expect(await readPart(value.id)).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 4,
    });
    expect(count(await events(), 'part.reorder_needed')).toBe(2);
  });

  it('clears the need with the suggested order and never announces one on receipt', async () => {
    const value = await part({ initialQuantity: 7, reorderPoint: 5 });
    await adjust(value.id, -5);
    const low = await readPart(value.id);
    expect(low).toMatchObject({
      onHand: 2,
      reorderNeeded: true,
      suggestedOrderQuantity: 4,
    });
    const placed = await ordered(value.id, low.suggestedOrderQuantity);
    const [line] = placed.lines;
    expect(await readPart(value.id)).toMatchObject({ reorderNeeded: false });
    const partial = await data(
      receive(placed, [{ lineId: line.id, quantity: 3 }])
    );
    // Stock lands on the reorder point, but what is still on order lifts it clear.
    expect(await readPart(value.id)).toMatchObject({
      onHand: 5,
      onOrder: 1,
      reorderNeeded: false,
    });
    await data(receive(partial, [{ lineId: line.id, quantity: 1 }]));
    expect(await readPart(value.id)).toMatchObject({
      onHand: 6,
      onOrder: 0,
      belowReorderPoint: false,
      reorderNeeded: false,
      suggestedOrderQuantity: 0,
    });
    expect(count(await events(), 'part.reorder_needed')).toBe(1);
  });

  it('announces a cancellation only when it leaves the part needing an order', async () => {
    const value = await part({
      initialQuantity: 2,
      reorderPoint: 5,
      reorderQuantity: 4,
    });
    // The first order leaves the part short, so the second may still be placed.
    const first = await ordered(value.id, 2);
    const second = await ordered(value.id, 4);
    await data(patch(first, { status: 'cancelled' }));
    expect(await readPart(value.id)).toMatchObject({
      onOrder: 4,
      reorderNeeded: false,
    });
    expect(count(await events(), 'part.reorder_needed')).toBe(0);
    await data(patch(second, { status: 'cancelled' }));
    expect(await readPart(value.id)).toMatchObject({
      onOrder: 0,
      reorderNeeded: true,
      suggestedOrderQuantity: 4,
    });
    expect(count(await events(), 'part.reorder_needed')).toBe(1);
  });

  it('drafts an order from reorder suggestions that count what is on order', async () => {
    const covered = await part({
      sku: 'C-1',
      name: 'Covered',
      initialQuantity: 2,
      reorderPoint: 5,
    });
    await ordered(covered.id, 4);
    const partly = await part({
      sku: 'P-1',
      name: 'Alpha filter',
      unitCost: 4,
      initialQuantity: 1,
      reorderPoint: 10,
      reorderQuantity: 4,
    });
    await ordered(partly.id, 5);
    const fresh = await part({
      sku: 'F-1',
      name: 'Bravo belt',
      unitCost: 7.5,
      reorderPoint: 4,
      reorderQuantity: 6,
    });
    const healthy = await part({
      sku: 'H-1',
      name: 'Healthy',
      initialQuantity: 5,
      reorderPoint: 2,
    });
    const retired = await part({
      sku: 'R-1',
      name: 'Retired',
      reorderPoint: 5,
    });
    await data(
      send('/parts/' + retired.id, { active: false, version: 1 }, 'PATCH')
    );
    const level = await part({
      sku: 'L-1',
      name: 'Level',
      initialQuantity: 3,
      reorderPoint: 3,
    });
    // Sitting on the reorder point still needs ordering, and always something.
    expect(level).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 1,
    });
    const chosen = await data(
      send('/purchase-orders/from-reorder', {
        supplier: 'Belt House',
        partIds: [fresh.id],
      })
    );
    expect(chosen).toMatchObject({
      number: 'PO-000003',
      lines: [{ sku: 'F-1', quantity: 6 }],
      skipped: [],
    });
    const response = await send('/purchase-orders/from-reorder', {
      supplier: 'Acme Industrial',
    });
    expect(response.status).toBe(201);
    const suggested = (await response.json()).data;
    expect(suggested).toMatchObject({
      number: 'PO-000004',
      supplier: 'Acme Industrial',
      status: 'draft',
      totalCost: 32,
      // Already on the Belt House draft, so not drafted a second time.
      skipped: [
        {
          partId: fresh.id,
          sku: 'F-1',
          purchaseOrderId: chosen.id,
          purchaseOrderNumber: 'PO-000003',
        },
      ],
    });
    expect(
      suggested.lines.map(
        (line: { sku: string; quantity: number; unitCost: number }) => [
          line.sku,
          line.quantity,
          line.unitCost,
        ]
      )
    ).toEqual([
      ['P-1', 8, 4],
      ['L-1', 1, 0],
    ]);
    await refused(
      send('/purchase-orders/from-reorder', {
        supplier: 'Acme',
        partIds: [covered.id, healthy.id, retired.id],
      }),
      409,
      'NOTHING_TO_ORDER'
    );
    const foreign = await part({ reorderPoint: 5 }, fixture.bob.cookie);
    for (const partIds of [[randomUUID()], [foreign.id]])
      await refused(
        send('/purchase-orders/from-reorder', { supplier: 'Acme', partIds }),
        404
      );
    for (const body of [
      {},
      { supplier: 'Acme', partIds: [] },
      { supplier: 'Acme', partIds: [fresh.id, fresh.id] },
      { supplier: 'Acme', lines: [] },
    ])
      await refused(send('/purchase-orders/from-reorder', body), 400);
    expect(
      (await data(fixture.request('/purchase-orders?status=draft'))).total
    ).toBe(2);
  });

  it('drafts and places each need once when planners order at the same time', async () => {
    const seal = await part({
      sku: 'SEAL-1',
      name: 'Seal',
      initialQuantity: 2,
      reorderPoint: 5,
      reorderQuantity: 4,
    });
    const first = await data(
      send('/purchase-orders/from-reorder', { supplier: 'Acme' })
    );
    expect(first.lines).toMatchObject([{ sku: 'SEAL-1', quantity: 4 }]);
    const again = await refused(
      send('/purchase-orders/from-reorder', { supplier: 'Seal House' }),
      409,
      'ALREADY_DRAFTED'
    );
    expect(again.message).toContain('PO-000001');
    await refused(
      send('/purchase-orders/from-reorder', {
        supplier: 'Seal House',
        partIds: [seal.id],
      }),
      409,
      'ALREADY_DRAFTED'
    );
    const gasket = await part({
      sku: 'GSK-1',
      name: 'Gasket',
      reorderPoint: 1,
    });
    const second = await data(
      send('/purchase-orders/from-reorder', { supplier: 'Seal House' })
    );
    expect(second).toMatchObject({
      lines: [{ partId: gasket.id }],
      skipped: [{ partId: seal.id, purchaseOrderNumber: 'PO-000001' }],
    });
    // A draft written by hand can still list the part, but placing both is refused.
    const manual = await draft([{ partId: seal.id, quantity: 4 }]);
    await place(first);
    const doubled = await refused(
      patch(manual, { status: 'ordered' }),
      409,
      'ALREADY_ON_ORDER'
    );
    expect(doubled.message).toBe(
      'SEAL-1 is already on order: PO-000001 lifts its stock plus open orders above the reorder point of 5. Remove it from PO-000003, or cancel PO-000001, before placing.'
    );
    expect(await readPart(seal.id)).toMatchObject({ onOrder: 4 });
    // Once the first order is gone, the need is uncovered and the draft may be placed.
    const current = await data(fixture.request('/purchase-orders/' + first.id));
    await data(patch(current, { status: 'cancelled' }));
    await place(manual);
    expect(await readPart(seal.id)).toMatchObject({
      onOrder: 4,
      reorderNeeded: false,
    });
  });

  it('bounds reorder quantities and keeps every suggestion an orderable line', async () => {
    for (const reorderQuantity of [1e-300, 0.0009, -1])
      await refused(
        send('/parts', {
          sku: 'Q-' + reorderQuantity,
          name: 'Q',
          reorderQuantity,
        }),
        400,
        'VALIDATION_ERROR'
      );
    const smallest = await part({
      sku: 'MIN-1',
      reorderPoint: 1e9,
      reorderQuantity: 0.001,
    });
    // Whole multiples would pass 1e9 by one multiple; the line limit caps them.
    expect(smallest).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 1e9,
    });
    await refused(
      send(
        '/parts/' + smallest.id,
        { reorderQuantity: 1e-300, version: smallest.version },
        'PATCH'
      ),
      400,
      'VALIDATION_ERROR'
    );
    const gap = await part({ sku: 'GAP-1', reorderPoint: 1e9 });
    expect(gap.suggestedOrderQuantity).toBe(1e9);
    // A reorder quantity stored before the minimum existed still gives a finite line.
    const legacy = await part({ sku: 'OLD-1', reorderPoint: 1e9, unitCost: 2 });
    fixture.db
      .prepare('UPDATE parts SET reorder_quantity = 1e-300 WHERE id = ?')
      .run(legacy.id);
    expect((await readPart(legacy.id)).suggestedOrderQuantity).toBe(1e9);
    const order = await data(
      send('/purchase-orders/from-reorder', {
        supplier: 'Acme',
        partIds: [legacy.id],
      })
    );
    expect(order).toMatchObject({
      totalCost: 2e9,
      lines: [{ quantity: 1e9, outstandingQuantity: 1e9 }],
    });
    const placed = await place(order);
    const received = await data(
      receive(placed, [{ lineId: placed.lines[0].id, quantity: 1 }])
    );
    expect(received).toMatchObject({
      status: 'partially_received',
      receivedCost: 2,
      lines: [{ receivedQuantity: 1, outstandingQuantity: 1e9 - 1 }],
    });
    expect(await readPart(legacy.id)).toMatchObject({
      onHand: 1,
      onOrder: 1e9 - 1,
      reorderNeeded: true,
    });
  });

  it('answers 409 when nothing needs ordering or too many parts do', async () => {
    await refused(
      send('/purchase-orders/from-reorder', { supplier: 'Acme' }),
      409,
      'NOTHING_TO_ORDER'
    );
    const stamp = new Date(fixture.now()).toISOString();
    const ids: string[] = [];
    transaction(fixture.db, () => {
      for (let index = 0; index <= PURCHASE_ORDER_LINE_LIMIT; index += 1) {
        const id = randomUUID();
        ids.push(id);
        fixture.db
          .prepare(
            "INSERT INTO parts VALUES (?, ?, ?, 'Filler', 'each', 1, 0, 5, 0, '', 1, 1, ?, ?)"
          )
          .run(id, fixture.alice.id, 'SKU-' + index, stamp, stamp);
      }
    });
    const tooMany = await refused(
      send('/purchase-orders/from-reorder', { supplier: 'Acme' }),
      409,
      'LINE_LIMIT'
    );
    expect(tooMany.message).toContain('201 parts need ordering');
    const capped = await data(
      send('/purchase-orders/from-reorder', {
        supplier: 'Acme',
        partIds: ids.slice(0, PURCHASE_ORDER_LINE_LIMIT),
      })
    );
    expect(capped).toMatchObject({
      lineCount: PURCHASE_ORDER_LINE_LIMIT,
      totalCost: 1200,
    });
  });
});
