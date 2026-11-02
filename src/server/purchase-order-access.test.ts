// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { transaction } from './database';
import {
  create,
  data,
  draft,
  fixture,
  part,
  patch,
  place,
  refused,
  send,
  setupPurchaseOrderFixture,
} from './purchase-orders.fixtures';

setupPurchaseOrderFixture();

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
