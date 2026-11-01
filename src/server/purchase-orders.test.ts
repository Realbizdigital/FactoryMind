// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import {
  configureWebhookDispatch,
  dispatchWebhooks,
  OPEN_PURCHASE_ORDER_LIMIT,
  PURCHASE_ORDER_LIMIT,
  PURCHASE_ORDER_LINE_LIMIT,
} from './operations';
import type { WebhookRequest } from './webhook-transport';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let sent: WebhookRequest[];
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  sent = [];
  restore = configureWebhookDispatch({
    automatic: false,
    transport: async (request) => {
      sent.push(request);
      return { status: 204 };
    },
  });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

type Order = {
  id: string;
  number: string;
  version: number;
  lines: { id: string }[];
};
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  code?: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  const error = (await value.json()).error;
  if (code) expect(error.code).toBe(code);
  return error as { code: string; message: string };
}
const send = (path: string, body: unknown, method = 'POST', cookie?: string) =>
  fixture.request(path, { method, body, cookie });
const part = (body: Record<string, unknown> = {}, cookie?: string) =>
  data(
    send(
      '/parts',
      { sku: 'BRG-6204', name: 'Bearing 6204', ...body },
      'POST',
      cookie
    )
  );
const readPart = (id: string) => data(fixture.request('/parts/' + id));
const move = (id: string, body: unknown) =>
  data(send('/parts/' + id + '/transactions', body));
const adjust = (id: string, quantity: number) =>
  move(id, { kind: 'adjust', quantity, note: 'Count' });
const create = (
  lines: unknown[],
  extra: Record<string, unknown> = {},
  cookie?: string
) =>
  send(
    '/purchase-orders',
    { supplier: 'Acme Bearings', lines, ...extra },
    'POST',
    cookie
  );
const draft = (lines: unknown[], extra: Record<string, unknown> = {}) =>
  data(create(lines, extra));
const patch = (order: Order, body: Record<string, unknown>) =>
  send(
    '/purchase-orders/' + order.id,
    { version: order.version, ...body },
    'PATCH'
  );
const place = (order: Order) => data(patch(order, { status: 'ordered' }));
const receive = (
  order: Order,
  lines: { lineId: string; quantity: number }[],
  extra: Record<string, unknown> = {}
) =>
  send(`/purchase-orders/${order.id}/receipts`, {
    lines,
    version: order.version,
    ...extra,
  });
const ordered = async (partId: string, quantity: number, unitCost?: number) =>
  place(await draft([{ partId, quantity, unitCost }]));
const events = async () =>
  (await data(fixture.request('/audit?limit=100'))).items.map(
    (item: { event: string }) => item.event
  );
const count = (list: string[], event: string) =>
  list.filter((item) => item === event).length;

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

describe('listing purchase orders', () => {
  it('reads a page in time that follows the page, not the order history', async () => {
    const stamp = new Date(fixture.now()).toISOString();
    const parts: string[] = [];
    const orders: string[] = [];
    transaction(fixture.db, () => {
      const insertPart = fixture.db.prepare(
        "INSERT INTO parts (id, user_id, sku, name, unit, unit_cost, on_hand, reorder_point, reorder_quantity, location, active, version, created_at, updated_at) VALUES (?, ?, ?, 'Filler', 'each', 1, 0, 10, 5, '', 1, 1, ?, ?)"
      );
      const insertOrder = fixture.db.prepare(
        "INSERT INTO purchase_orders (id, user_id, number, supplier, supplier_reference, status, note, ordered_at, closed_at, created_at, updated_at) VALUES (?, ?, ?, 'Filler', '', 'received', '', ?, ?, ?, ?)"
      );
      const insertLine = fixture.db.prepare(
        'INSERT INTO purchase_order_lines (id, user_id, purchase_order_id, part_id, position, quantity, unit_cost, received_quantity) VALUES (?, ?, ?, ?, ?, 1, 1, 1)'
      );
      for (let index = 0; index < 300; index += 1) {
        parts.push(randomUUID());
        insertPart.run(
          parts[index],
          fixture.alice.id,
          'SKU-' + index,
          stamp,
          stamp
        );
      }
      for (let index = 0; index < 1000; index += 1) {
        orders.push(randomUUID());
        insertOrder.run(
          orders[index],
          fixture.alice.id,
          index + 1,
          stamp,
          stamp,
          stamp,
          stamp
        );
        for (let line = 0; line < 20; line += 1)
          insertLine.run(
            randomUUID(),
            fixture.alice.id,
            orders[index],
            parts[(index * 20 + line) % parts.length],
            line + 1
          );
      }
    });
    const timed = async (path: string) => {
      const started = performance.now();
      const body = await data(fixture.request(path));
      return { body, elapsed: performance.now() - started };
    };
    const page = await timed('/purchase-orders?limit=100');
    expect(page.body.total).toBe(1000);
    expect(page.body.items[0]).toMatchObject({
      number: 'PO-001000',
      lineCount: 20,
      totalCost: 20,
      receivedCost: 20,
    });
    const workspace = await timed('/account/workspace');
    expect(workspace.body.purchaseOrders.items).toHaveLength(100);
    const one = await timed('/purchase-orders/' + orders[0]);
    expect(one.body.lines).toHaveLength(20);
    // 1,000 orders of 20 lines took 6.7 s per page when every line was aggregated.
    for (const { elapsed } of [page, workspace, one])
      expect(elapsed).toBeLessThan(1000);
  });

  it('filters by status, supplier, number and part, newest first', async () => {
    const pin = await part({ sku: 'PIN-1', name: 'Pin' });
    const bolt = await part({ sku: 'BOLT-1', name: 'Bolt' });
    await draft([{ partId: pin.id, quantity: 1 }], {
      supplierReference: 'Q-1',
    });
    await place(
      await draft([{ partId: bolt.id, quantity: 1 }], { supplier: 'Bolt & Co' })
    );
    const third = await place(
      await draft(
        [
          { partId: pin.id, quantity: 1 },
          { partId: bolt.id, quantity: 1 },
        ],
        { supplier: 'Acme Hydraulics', supplierReference: 'RFQ-77' }
      )
    );
    await data(patch(third, { status: 'cancelled' }));
    const numbers = async (query = '') =>
      (await data(fixture.request('/purchase-orders' + query))).items.map(
        (item: { number: string }) => Number(item.number.slice(3))
      );
    expect(await numbers()).toEqual([3, 2, 1]);
    expect(await numbers('?status=draft')).toEqual([1]);
    expect(await numbers('?status=open')).toEqual([2, 1]);
    expect(await numbers('?status=cancelled')).toEqual([3]);
    expect(await numbers('?search=acme')).toEqual([3, 1]);
    expect(await numbers('?search=rfq')).toEqual([3]);
    expect(await numbers('?search=PO-000002')).toEqual([2]);
    expect(await numbers('?search=1')).toEqual([1]);
    expect(await numbers('?search=' + encodeURIComponent('%'))).toEqual([]);
    expect(await numbers('?partId=' + bolt.id)).toEqual([3, 2]);
    const page = await data(
      fixture.request('/purchase-orders?limit=1&offset=1')
    );
    expect(page).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.items).toEqual([
      expect.objectContaining({
        number: 'PO-000002',
        supplier: 'Bolt & Co',
        status: 'ordered',
        lineCount: 1,
      }),
    ]);
    expect(page.items[0].lines).toBeUndefined();
    for (const query of ['?status=closed', '?partId=nope', '?limit=101'])
      await refused(fixture.request('/purchase-orders' + query), 400);
  });
});

describe('access to purchase orders', () => {
  it('keeps orders and their parts private to the account', async () => {
    const value = await part();
    const order = await draft([{ partId: value.id, quantity: 2 }]);
    const bob = (path: string, method = 'GET', body?: unknown) =>
      fixture.request(path, { method, body, cookie: fixture.bob.cookie });
    expect((await bob('/purchase-orders/' + order.id)).status).toBe(404);
    expect(
      (
        await bob('/purchase-orders/' + order.id, 'PATCH', {
          status: 'ordered',
          version: 1,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await bob(`/purchase-orders/${order.id}/receipts`, 'POST', {
          lines: [{ lineId: order.lines[0].id, quantity: 1 }],
          version: order.version,
        })
      ).status
    ).toBe(404);
    expect((await data(bob('/purchase-orders'))).total).toBe(0);
    expect((await data(bob('/purchase-orders?partId=' + value.id))).total).toBe(
      0
    );
    await refused(
      create([{ partId: value.id, quantity: 1 }], {}, fixture.bob.cookie),
      404
    );
    expect(
      (await data(fixture.request('/purchase-orders/' + order.id))).status
    ).toBe('draft');
  });

  it('requires the inventory scopes and a role that may write inventory', async () => {
    const value = await part();
    const order = await draft([{ partId: value.id, quantity: 2 }]);
    const token = async (scopes: string[]) =>
      (
        await data(
          send('/auth/tokens', {
            name: scopes.join(' '),
            password: 'Test-only-password-2026',
            scopes,
            expiresInDays: 1,
          })
        )
      ).secret;
    const reader = await token(['inventory:read']);
    const outsider = await token(['assets:read']);
    const as =
      (secret: string) =>
      (path: string, method = 'GET', body?: unknown) =>
        fixture.request(path, {
          cookie: '',
          origin: '',
          method,
          body,
          headers: { Authorization: 'Bearer ' + secret },
        });
    expect((await as(reader)('/purchase-orders')).status).toBe(200);
    expect((await as(reader)('/purchase-orders/' + order.id)).status).toBe(200);
    for (const [path, method, body] of [
      ['/purchase-orders', 'POST', { supplier: 'X', lines: [] }],
      ['/purchase-orders/from-reorder', 'POST', { supplier: 'X' }],
      [
        '/purchase-orders/' + order.id,
        'PATCH',
        { status: 'ordered', version: 1 },
      ],
      [
        `/purchase-orders/${order.id}/receipts`,
        'POST',
        { lines: [{ lineId: order.lines[0].id, quantity: 1 }], version: 1 },
      ],
    ] as const)
      expect((await as(reader)(path, method, body)).status, path).toBe(403);
    expect((await as(outsider)('/purchase-orders')).status).toBe(403);
    const invitation = await data(
      send('/account/team/invitations', { role: 'viewer', expiresInDays: 3 })
    );
    await data(
      send(
        '/account/memberships/accept',
        { code: invitation.code },
        'POST',
        fixture.bob.cookie
      )
    );
    await data(
      send(
        '/account/memberships/active',
        { workspaceId: fixture.alice.id },
        'POST',
        fixture.bob.cookie
      )
    );
    const viewer = await data(
      fixture.request('/purchase-orders', { cookie: fixture.bob.cookie })
    );
    expect(viewer.items.map((item: { id: string }) => item.id)).toEqual([
      order.id,
    ]);
    await refused(
      create([{ partId: value.id, quantity: 1 }], {}, fixture.bob.cookie),
      403,
      'ROLE_FORBIDDEN'
    );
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
