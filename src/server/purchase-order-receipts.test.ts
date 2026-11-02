// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { dispatchWebhooks } from './operations';
import {
  adjust,
  count,
  data,
  draft,
  events,
  fixture,
  move,
  ordered,
  part,
  patch,
  place,
  readPart,
  receive,
  refused,
  send,
  sent,
  setupPurchaseOrderFixture,
} from './purchase-orders.fixtures';

setupPurchaseOrderFixture();

describe('receiving', () => {
  it('posts receipts to the stock ledger exactly like manual receipts', async () => {
    const viaOrder = await part({
      sku: 'A-1',
      unitCost: 10,
      initialQuantity: 10,
    });
    const manual = await part({
      sku: 'B-1',
      unitCost: 10,
      initialQuantity: 10,
    });
    const placed = await ordered(viaOrder.id, 30, 14);
    const [line] = placed.lines;
    const response = await receive(
      placed,
      [{ lineId: line.id, quantity: 10 }],
      { note: 'Delivery note 7781' }
    );
    expect(response.status).toBe(201);
    const partial = (await response.json()).data;
    expect(partial).toMatchObject({
      status: 'partially_received',
      receivedCost: 140,
      closedAt: null,
      version: placed.version + 1,
      lines: [{ receivedQuantity: 10, outstandingQuantity: 20 }],
    });
    await move(manual.id, { kind: 'receive', quantity: 10, unitCost: 14 });
    expect(await readPart(viaOrder.id)).toMatchObject({
      onHand: 20,
      unitCost: 12,
      onOrder: 20,
    });
    expect(await readPart(manual.id)).toMatchObject({
      onHand: 20,
      unitCost: 12,
    });
    fixture.advance(3600000);
    const complete = await data(
      receive(partial, [{ lineId: line.id, quantity: 20 }])
    );
    expect(complete).toMatchObject({
      status: 'received',
      closedAt: new Date(fixture.now()).toISOString(),
      receivedCost: 420,
      lines: [{ receivedQuantity: 30, outstandingQuantity: 0 }],
    });
    await move(manual.id, { kind: 'receive', quantity: 20, unitCost: 14 });
    const ledger = async (id: string) =>
      (await data(fixture.request('/parts/' + id + '/transactions'))).items.map(
        (item: {
          kind: string;
          quantity: number;
          unitCost: number;
          balanceAfter: number;
        }) => [item.kind, item.quantity, item.unitCost, item.balanceAfter]
      );
    expect(await ledger(viaOrder.id)).toEqual(await ledger(manual.id));
    expect(await readPart(viaOrder.id)).toMatchObject({
      onHand: 40,
      unitCost: 13,
      stockValue: 520,
      onOrder: 0,
    });
    const notes = (
      await data(fixture.request('/parts/' + viaOrder.id + '/transactions'))
    ).items.map((item: { note: string }) => item.note);
    expect(notes).toEqual([
      'PO-000001',
      'PO-000001: Delivery note 7781',
      'Opening balance',
    ]);
    await refused(
      receive(complete, [{ lineId: line.id, quantity: 1 }]),
      409,
      'ORDER_CLOSED'
    );
    const recorded = await events();
    expect(count(recorded, 'purchase_order.received')).toBe(2);
    expect(count(recorded, 'part.receive')).toBe(6);
    // The ledger and the order agree on when the goods arrived.
    const [latest] = (
      await data(fixture.request('/parts/' + viaOrder.id + '/transactions'))
    ).items;
    expect(latest.createdAt).toBe(complete.closedAt);
  });

  it('refuses a retried or stale receipt instead of posting it twice', async () => {
    const value = await part({ unitCost: 1 });
    const placed = await ordered(value.id, 10);
    const lines = [{ lineId: placed.lines[0].id, quantity: 5 }];
    const first = await data(receive(placed, lines, { note: 'Delivery 7731' }));
    const retried = await refused(
      receive(placed, lines, { note: 'Delivery 7731' }),
      409,
      'VERSION_CONFLICT'
    );
    expect(retried.message).toContain('PO-000001 changed');
    expect(await readPart(value.id)).toMatchObject({ onHand: 5, onOrder: 5 });
    expect(first).toMatchObject({
      status: 'partially_received',
      lines: [{ receivedQuantity: 5, outstandingQuantity: 5 }],
    });
    // Without a version, or dated by the caller, the receipt is not accepted at all.
    for (const extra of [
      { version: undefined },
      { receivedAt: new Date(fixture.now()).toISOString() },
    ])
      await refused(receive(first, lines, extra), 400, 'VALIDATION_ERROR');
    expect(await data(receive(first, lines))).toMatchObject({
      status: 'received',
      version: first.version + 1,
    });
    expect((await readPart(value.id)).onHand).toBe(10);
  });

  it('refuses over-receipt and unknown lines without posting', async () => {
    const shaft = await part({ sku: 'SFT-1', name: 'Shaft' });
    const seal = await part({ sku: 'SEAL-1', name: 'Seal' });
    const order = await draft([
      { partId: shaft.id, quantity: 5 },
      { partId: seal.id, quantity: 2 },
    ]);
    const [shaftLine, sealLine] = order.lines;
    await refused(
      receive(order, [{ lineId: shaftLine.id, quantity: 1 }]),
      409,
      'ORDER_NOT_PLACED'
    );
    const placed = await place(order);
    const over = await refused(
      receive(placed, [
        { lineId: shaftLine.id, quantity: 3 },
        { lineId: sealLine.id, quantity: 3 },
      ]),
      409,
      'OVER_RECEIPT'
    );
    expect(over.message).toBe(
      'Only 2 each of SEAL-1 remain to be received on PO-000001.'
    );
    expect((await readPart(shaft.id)).onHand).toBe(0);
    const other = await ordered(seal.id, 1);
    for (const lineId of [randomUUID(), other.lines[0].id])
      await refused(receive(placed, [{ lineId, quantity: 1 }]), 404);
    for (const lines of [
      [],
      [{ lineId: shaftLine.id, quantity: 0 }],
      [
        { lineId: shaftLine.id, quantity: 1 },
        { lineId: shaftLine.id, quantity: 1 },
      ],
    ])
      await refused(receive(placed, lines), 400);
    expect(
      (await data(fixture.request('/purchase-orders/' + placed.id))).status
    ).toBe('ordered');
    expect((await readPart(seal.id)).onHand).toBe(0);
  });

  it('completes a line from decimal receipts that do not add up exactly', async () => {
    const oil = await part({ sku: 'OIL-46', unit: 'litre' });
    const placed = await ordered(oil.id, 0.3, 2);
    const [line] = placed.lines;
    const first = await data(
      receive(placed, [{ lineId: line.id, quantity: 0.1 }])
    );
    const done = await data(
      receive(first, [{ lineId: line.id, quantity: 0.2 }])
    );
    expect(done).toMatchObject({
      status: 'received',
      lines: [{ receivedQuantity: 0.3, outstandingQuantity: 0 }],
    });
  });

  it('keeps receipts and closes the remainder when a partly received order is cancelled', async () => {
    const value = await part({
      unitCost: 5,
      initialQuantity: 1,
      reorderPoint: 10,
      reorderQuantity: 4,
    });
    expect(value).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 12,
    });
    const placed = await ordered(value.id, 12, 6);
    expect(await readPart(value.id)).toMatchObject({
      onOrder: 12,
      belowReorderPoint: true,
      reorderNeeded: false,
      suggestedOrderQuantity: 0,
    });
    const partial = await data(
      receive(placed, [{ lineId: placed.lines[0].id, quantity: 4 }])
    );
    expect(await readPart(value.id)).toMatchObject({
      onHand: 5,
      onOrder: 8,
      reorderNeeded: false,
    });
    const cancelled = await data(patch(partial, { status: 'cancelled' }));
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      receivedCost: 24,
      lines: [{ receivedQuantity: 4, outstandingQuantity: 0 }],
    });
    expect(await readPart(value.id)).toMatchObject({
      onHand: 5,
      onOrder: 0,
      reorderNeeded: true,
      suggestedOrderQuantity: 8,
    });
    expect(
      (await data(fixture.request('/parts/' + value.id + '/transactions')))
        .total
    ).toBe(2);
    const recorded = await events();
    expect(count(recorded, 'purchase_order.cancelled')).toBe(1);
    // Uncovered by the cancellation, so the part needs ordering again.
    expect(count(recorded, 'part.reorder_needed')).toBe(1);
  });
});

describe('purchase order webhooks', () => {
  it('publishes receipts and stays quiet about parts covered by open orders', async () => {
    const hook = await data(
      send('/account/webhooks', {
        name: 'Stores',
        url: 'https://hooks.example.com/stores',
        events: ['part.reorder_needed', 'purchase_order.received'],
        password: 'Test-only-password-2026',
      })
    );
    const planned = await part({
      sku: 'PLN-1',
      initialQuantity: 8,
      reorderPoint: 5,
      reorderQuantity: 5,
    });
    const placed = await ordered(planned.id, 5);
    // Ordered ahead: falling below the point is already covered.
    await adjust(planned.id, -4);
    await data(receive(placed, [{ lineId: placed.lines[0].id, quantity: 5 }]));
    const unplanned = await part({
      sku: 'UNP-1',
      initialQuantity: 3,
      reorderPoint: 2,
    });
    await adjust(unplanned.id, -1);
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(2);
    const bodies = sent.map((request) => JSON.parse(request.body));
    expect(bodies.map((body) => body.event).sort()).toEqual([
      'part.reorder_needed',
      'purchase_order.received',
    ]);
    const receipt = bodies.find(
      (body) => body.event === 'purchase_order.received'
    );
    expect(receipt.data.purchaseOrder).toMatchObject({
      number: 'PO-000001',
      status: 'received',
      lines: [{ sku: 'PLN-1', receivedQuantity: 5 }],
    });
    const reorder = bodies.find((body) => body.event === 'part.reorder_needed');
    expect(reorder.data.part).toMatchObject({ sku: 'UNP-1', onOrder: 0 });
    expect(sent[0].url).toBe(hook.webhook.url);
  });
});
