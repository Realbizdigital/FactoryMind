// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { PART_LIMIT } from './operations/inventory';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body: unknown, method = 'POST', cookie?: string) =>
  fixture.request(path, { method, body, cookie });
const create = (body: Record<string, unknown>, cookie?: string) =>
  data(
    send(
      '/parts',
      { sku: 'BRG-6204', name: 'Bearing 6204', ...body },
      'POST',
      cookie
    )
  );
const move = (id: string, body: unknown) =>
  send('/parts/' + id + '/transactions', body);

describe('parts catalog', () => {
  it('creates parts with defaults and an opening balance in the ledger', async () => {
    const empty = await create({});
    expect(empty).toMatchObject({
      sku: 'BRG-6204',
      unit: 'each',
      unitCost: 0,
      onHand: 0,
      reorderPoint: 0,
      location: '',
      active: true,
      onOrder: 0,
      belowReorderPoint: false,
      reorderNeeded: false,
      suggestedOrderQuantity: 0,
      stockValue: 0,
      version: 1,
    });
    const stocked = await create({
      sku: 'OIL-46',
      name: 'Hydraulic oil ISO 46',
      unit: 'litre',
      unitCost: 3.5,
      initialQuantity: 40,
      reorderPoint: 20,
      reorderQuantity: 60,
      location: 'Store A',
    });
    expect(stocked).toMatchObject({
      onHand: 40,
      unitCost: 3.5,
      stockValue: 140,
      belowReorderPoint: false,
      version: 2,
    });
    const ledger = await data(
      fixture.request('/parts/' + stocked.id + '/transactions')
    );
    expect(ledger.items).toEqual([
      expect.objectContaining({
        kind: 'receive',
        quantity: 40,
        unitCost: 3.5,
        balanceAfter: 40,
        note: 'Opening balance',
        workOrderId: null,
      }),
    ]);
  });

  it('rejects duplicate SKUs regardless of case and keeps accounts separate', async () => {
    await create({});
    const clash = await send('/parts', { sku: 'brg-6204', name: 'Copy' });
    expect(clash.status).toBe(409);
    expect((await clash.json()).error.code).toBe('DUPLICATE_SKU');
    await create({}, fixture.bob.cookie);
    const other = await create({ sku: 'OTHER' });
    const rename = await send(
      '/parts/' + other.id,
      { sku: 'BRG-6204', version: 1 },
      'PATCH'
    );
    expect(rename.status).toBe(409);
    expect(
      (
        await fixture.request('/parts/' + other.id, {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
  });

  it('edits metadata with versions but never stock directly', async () => {
    const value = await create({ unitCost: 4 });
    const edited = await data(
      send(
        '/parts/' + value.id,
        { name: 'Deep groove bearing', unitCost: 5, active: false, version: 1 },
        'PATCH'
      )
    );
    expect(edited).toMatchObject({
      name: 'Deep groove bearing',
      unitCost: 5,
      active: false,
      version: 2,
    });
    expect(
      (await send('/parts/' + value.id, { name: 'x', version: 1 }, 'PATCH'))
        .status
    ).toBe(409);
    expect(
      (await send('/parts/' + value.id, { onHand: 9, version: 2 }, 'PATCH'))
        .status
    ).toBe(400);
    expect(
      (await send('/parts/' + value.id, { version: 2 }, 'PATCH')).status
    ).toBe(400);
  });

  it('finds parts by text, stock state and activity', async () => {
    const low = await create({
      sku: 'FLT-10',
      name: 'Air filter',
      initialQuantity: 2,
      reorderPoint: 5,
      reorderQuantity: 3,
    });
    await create({
      sku: 'BLT-A42',
      name: 'V-belt A42',
      initialQuantity: 10,
      reorderPoint: 2,
    });
    await create({ sku: 'X_1%', name: 'Odd 100%' });
    expect(low).toMatchObject({
      belowReorderPoint: true,
      reorderNeeded: true,
      suggestedOrderQuantity: 6,
    });
    const names = async (query: string) =>
      (await data(fixture.request('/parts?' + query))).items.map(
        (item: { sku: string }) => item.sku
      );
    expect(await names('lowStock=true')).toEqual(['FLT-10']);
    expect(await names('lowStock=false')).toEqual(['X_1%', 'BLT-A42']);
    expect(await names('search=belt')).toEqual(['BLT-A42']);
    expect(await names('search=' + encodeURIComponent('_1%'))).toEqual([
      'X_1%',
    ]);
    expect(await names('search=' + encodeURIComponent('%'))).toEqual(['X_1%']);
    await data(
      send('/parts/' + low.id, { active: false, version: 2 }, 'PATCH')
    );
    expect(await names('lowStock=true')).toEqual([]);
    expect(await names('active=false')).toEqual(['FLT-10']);
    const summary = await data(fixture.request('/summary'));
    expect(summary.inventory).toEqual({
      belowReorderPoint: 0,
      toReorder: 0,
      stockValue: 0,
    });
  });

  it('suggests enough to lift stock above the reorder point, never onto it', async () => {
    const cases: [Record<string, number>, number][] = [
      // The fewest whole reorder quantities that clear the reorder point.
      [{ reorderPoint: 10, reorderQuantity: 4, initialQuantity: 1 }, 12],
      [{ reorderPoint: 10, reorderQuantity: 4, initialQuantity: 2 }, 12],
      [{ reorderPoint: 10, reorderQuantity: 4, initialQuantity: 10 }, 4],
      [{ reorderPoint: 1.2, reorderQuantity: 0.4 }, 1.6],
      // Without a reorder quantity, the gap plus one unit.
      [{ reorderPoint: 5, initialQuantity: 2 }, 4],
      [{ reorderPoint: 5, initialQuantity: 5 }, 1],
      [{ reorderPoint: 5, initialQuantity: 6 }, 0],
    ];
    for (const [index, [body, expected]] of cases.entries()) {
      const value = await create({ sku: 'SKU-' + index, ...body });
      expect(value.suggestedOrderQuantity, JSON.stringify(body)).toBe(expected);
    }
  });

  it('limits the number of parts per account', async () => {
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      for (let index = 0; index < PART_LIMIT; index += 1)
        fixture.db
          .prepare(
            "INSERT INTO parts VALUES (?, ?, ?, 'Filler', 'each', 0, 0, 0, 0, '', 1, 1, ?, ?)"
          )
          .run(randomUUID(), fixture.alice.id, 'SKU-' + index, stamp, stamp);
    });
    const response = await send('/parts', { sku: 'ONE-MORE', name: 'Extra' });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('STORAGE_LIMIT');
  });
});

describe('stock movements', () => {
  it('blends receipts into a moving average cost and keeps a running balance', async () => {
    const value = await create({ unitCost: 10, initialQuantity: 10 });
    const received = await data(
      move(value.id, {
        kind: 'receive',
        quantity: 30,
        unitCost: 14,
        note: 'PO 4411',
      })
    );
    expect(received.part).toMatchObject({
      onHand: 40,
      unitCost: 13,
      stockValue: 520,
    });
    expect(received.transaction).toMatchObject({
      kind: 'receive',
      quantity: 30,
      unitCost: 14,
      balanceAfter: 40,
      note: 'PO 4411',
    });
    const atAverage = await data(
      move(value.id, { kind: 'receive', quantity: 10 })
    );
    expect(atAverage.part).toMatchObject({ onHand: 50, unitCost: 13 });
    const counted = await data(
      move(value.id, { kind: 'adjust', quantity: -5, note: 'Cycle count' })
    );
    expect(counted.part).toMatchObject({ onHand: 45, unitCost: 13 });
    expect(counted.transaction).toMatchObject({
      unitCost: 13,
      balanceAfter: 45,
    });
    const ledger = await data(
      fixture.request('/parts/' + value.id + '/transactions?limit=2')
    );
    expect(ledger.total).toBe(4);
    expect(
      ledger.items.map((item: { balanceAfter: number }) => item.balanceAfter)
    ).toEqual([45, 50]);
  });

  it('refuses movements that would leave negative stock or lack a reason', async () => {
    const value = await create({ initialQuantity: 3 });
    const short = await move(value.id, {
      kind: 'adjust',
      quantity: -4,
      note: 'Lost',
    });
    expect(short.status).toBe(409);
    expect((await short.json()).error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      message: expect.stringContaining('Only 3 each of BRG-6204'),
    });
    for (const body of [
      { kind: 'adjust', quantity: 1 },
      { kind: 'adjust', quantity: 0, note: 'zero' },
      { kind: 'receive', quantity: 0 },
      { kind: 'receive', quantity: -1 },
      { kind: 'issue', quantity: 1 },
      { kind: 'receive', quantity: 1, unitCost: -1 },
    ])
      expect((await move(value.id, body)).status, JSON.stringify(body)).toBe(
        400
      );
    const zeroed = await data(
      move(value.id, { kind: 'adjust', quantity: -3, note: 'Scrapped' })
    );
    expect(zeroed.part.onHand).toBe(0);
    const fresh = await data(
      move(value.id, { kind: 'receive', quantity: 2, unitCost: 7 })
    );
    expect(fresh.part.unitCost).toBe(7);
    expect(
      (await data(fixture.request('/audit'))).items.map(
        (item: { event: string }) => item.event
      )
    ).toEqual(
      expect.arrayContaining(['part.created', 'part.receive', 'part.adjust'])
    );
  });

  it('enforces ownership and the inventory scopes', async () => {
    const value = await create({ initialQuantity: 5 });
    expect(
      (
        await fixture.request('/parts/' + value.id + '/transactions', {
          method: 'POST',
          cookie: fixture.bob.cookie,
          body: { kind: 'receive', quantity: 1 },
        })
      ).status
    ).toBe(404);
    const minted = await data(
      send('/auth/tokens', {
        name: 'Stores',
        password: 'Test-only-password-2026',
        scopes: ['inventory:read'],
        expiresInDays: 1,
      })
    );
    const as = (path: string, method = 'GET', body?: unknown) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        body,
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
    expect((await as('/parts?lowStock=true')).status).toBe(200);
    expect(
      (
        await as('/parts/' + value.id + '/transactions', 'POST', {
          kind: 'receive',
          quantity: 1,
        })
      ).status
    ).toBe(403);
  });
});
