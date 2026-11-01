// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const DAY = 86400000;
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body: unknown, method = 'POST', cookie?: string) =>
  fixture.request(path, { method, body, cookie });
const post = (path: string, body: unknown, cookie?: string) =>
  data(send(path, body, 'POST', cookie));
const iso = (offset: number) => new Date(fixture.now() + offset).toISOString();

async function setup() {
  const pump = await post('/assets', { name: 'Pump', equipmentType: 'Pump' });
  const fan = await post('/assets', { name: 'Fan', equipmentType: 'Fan' });
  const bearing = await post('/parts', {
    sku: 'BRG',
    name: 'Bearing',
    unitCost: 10,
    initialQuantity: 10,
  });
  const seal = await post('/parts', {
    sku: 'SEAL',
    name: 'Seal kit',
    unitCost: 4,
    initialQuantity: 5,
  });
  const repair = await post('/work-orders', {
    title: 'Replace bearing',
    assetId: pump.id,
    maintenanceType: 'corrective',
  });
  return { pump, fan, bearing, seal, repair };
}
const book = (orderId: string, body: unknown) =>
  send('/work-orders/' + orderId + '/parts', body);

describe('parts on work orders', () => {
  it('issues at the average cost and credits returns at the issued cost', async () => {
    const { bearing, repair } = await setup();
    const issued = await data(
      book(repair.id, { partId: bearing.id, quantity: 4, note: 'Drive end' })
    );
    expect(issued.parts).toEqual([
      {
        partId: bearing.id,
        sku: 'BRG',
        name: 'Bearing',
        unit: 'each',
        quantity: 4,
        cost: 40,
      },
    ]);
    // A dearer receipt moves the average; later issues use the new average.
    await post('/parts/' + bearing.id + '/transactions', {
      kind: 'receive',
      quantity: 6,
      unitCost: 20,
    });
    expect((await data(fixture.request('/parts/' + bearing.id))).unitCost).toBe(
      15
    );
    await data(book(repair.id, { partId: bearing.id, quantity: 2 }));
    // Returned units come back at the order's average issue cost: 70 / 6.
    const returned = await data(
      book(repair.id, { partId: bearing.id, quantity: 3, kind: 'return' })
    );
    expect(returned.parts[0]).toMatchObject({ quantity: 3, cost: 35 });
    expect(returned.totals).toEqual({
      partsCost: 35,
      laborHours: 0,
      laborCost: 0,
      totalCost: 35,
    });
    const part = await data(fixture.request('/parts/' + bearing.id));
    expect(part.onHand).toBe(13);
    const ledger = await data(
      fixture.request('/parts/' + bearing.id + '/transactions')
    );
    expect(
      ledger.items.map(
        (item: {
          kind: string;
          quantity: number;
          workOrderId: string | null;
        }) => [item.kind, item.quantity, item.workOrderId]
      )
    ).toEqual([
      ['return', 3, repair.id],
      ['issue', -2, repair.id],
      ['receive', 6, null],
      ['issue', -4, repair.id],
      ['receive', 10, null],
    ]);
  });

  it('refuses over-issues, over-returns, inactive parts and cancelled orders', async () => {
    const { bearing, seal, repair } = await setup();
    const short = await book(repair.id, { partId: seal.id, quantity: 6 });
    expect((await short.json()).error.code).toBe('INSUFFICIENT_STOCK');
    await data(book(repair.id, { partId: seal.id, quantity: 2 }));
    const tooMany = await book(repair.id, {
      partId: seal.id,
      quantity: 3,
      kind: 'return',
    });
    expect(tooMany.status).toBe(409);
    expect((await tooMany.json()).error).toMatchObject({
      code: 'RETURN_EXCEEDS_ISSUED',
      message: expect.stringContaining('Only 2 each of SEAL'),
    });
    const never = await book(repair.id, {
      partId: bearing.id,
      quantity: 1,
      kind: 'return',
    });
    expect((await never.json()).error.code).toBe('RETURN_EXCEEDS_ISSUED');
    await data(
      send('/parts/' + bearing.id, { active: false, version: 2 }, 'PATCH')
    );
    const inactive = await book(repair.id, { partId: bearing.id, quantity: 1 });
    expect((await inactive.json()).error.code).toBe('PART_INACTIVE');
    await data(
      send(
        '/work-orders/' + repair.id,
        { status: 'cancelled', version: 1 },
        'PATCH'
      )
    );
    const cancelled = await book(repair.id, { partId: seal.id, quantity: 1 });
    expect((await cancelled.json()).error.code).toBe('ORDER_CANCELLED');
    for (const body of [
      { partId: seal.id, quantity: 0 },
      { partId: seal.id, quantity: 1, kind: 'adjust' },
      { partId: 'not-a-uuid', quantity: 1 },
    ])
      expect((await book(repair.id, body)).status, JSON.stringify(body)).toBe(
        400
      );
  });

  it('keeps work orders and parts private to their account', async () => {
    const { seal, repair } = await setup();
    const foreignPart = await post(
      '/parts',
      { sku: 'X', name: 'Foreign', initialQuantity: 5 },
      fixture.bob.cookie
    );
    expect(
      (await book(repair.id, { partId: foreignPart.id, quantity: 1 })).status
    ).toBe(404);
    expect(
      (
        await fixture.request('/work-orders/' + repair.id + '/parts', {
          method: 'POST',
          cookie: fixture.bob.cookie,
          body: { partId: seal.id, quantity: 1 },
        })
      ).status
    ).toBe(404);
    expect(
      (
        await fixture.request('/work-orders/' + repair.id + '/costs', {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
  });
});

describe('labor', () => {
  it('logs and removes labor with costs and validation', async () => {
    const { repair } = await setup();
    const path = '/work-orders/' + repair.id + '/labor';
    const first = await post(path, {
      technician: 'Ana',
      hours: 1.5,
      hourlyRate: 40,
      performedAt: iso(-DAY),
      note: 'Diagnosis',
    });
    expect(first.labor[0]).toMatchObject({
      technician: 'Ana',
      hours: 1.5,
      hourlyRate: 40,
      cost: 60,
      performedAt: iso(-DAY),
    });
    const second = await post(path, { technician: 'Ben', hours: 2 });
    expect(second.labor[1]).toMatchObject({
      hourlyRate: 0,
      cost: 0,
      performedAt: iso(0),
    });
    expect(second.totals).toEqual({
      partsCost: 0,
      laborHours: 3.5,
      laborCost: 60,
      totalCost: 60,
    });
    for (const body of [
      { technician: '', hours: 1 },
      { technician: 'Ana', hours: 0 },
      { technician: 'Ana', hours: 25 },
      { technician: 'Ana', hours: 1, hourlyRate: -1 },
    ])
      expect((await send(path, body)).status, JSON.stringify(body)).toBe(400);
    const future = await send(path, {
      technician: 'Ana',
      hours: 1,
      performedAt: iso(DAY),
    });
    expect((await future.json()).error.code).toBe('INVALID_TIMESTAMP');
    const removed = await data(
      fixture.request(path + '/' + first.labor[0].id, { method: 'DELETE' })
    );
    expect(
      removed.labor.map((entry: { technician: string }) => entry.technician)
    ).toEqual(['Ben']);
    expect(
      (
        await fixture.request(path + '/' + first.labor[0].id, {
          method: 'DELETE',
        })
      ).status
    ).toBe(404);
    const other = await post('/work-orders', { title: 'Other' });
    expect(
      (
        await fixture.request(
          '/work-orders/' + other.id + '/labor/' + second.labor[1].id,
          { method: 'DELETE' }
        )
      ).status
    ).toBe(404);
  });
});

describe('maintenance cost report', () => {
  it('combines parts and labor by asset and maintenance type within the window', async () => {
    const { pump, fan, bearing, seal, repair } = await setup();
    await data(book(repair.id, { partId: bearing.id, quantity: 2 }));
    await post('/work-orders/' + repair.id + '/labor', {
      technician: 'Ana',
      hours: 2,
      hourlyRate: 50,
    });
    const service = await post('/work-orders', {
      title: 'Service fan',
      assetId: fan.id,
      maintenanceType: 'preventive',
    });
    await data(book(service.id, { partId: seal.id, quantity: 1 }));
    const general = await post('/work-orders', { title: 'Tidy store' });
    await post('/work-orders/' + general.id + '/labor', {
      technician: 'Ben',
      hours: 1,
      hourlyRate: 30,
    });
    await post('/work-orders/' + service.id + '/labor', {
      technician: 'Old',
      hours: 4,
      hourlyRate: 100,
      performedAt: iso(-100 * DAY),
    });
    const report = await data(fixture.request('/maintenance-costs'));
    expect(report).toMatchObject({
      assetId: null,
      totals: { partsCost: 24, laborHours: 3, laborCost: 130, totalCost: 154 },
    });
    expect(report.byAsset).toEqual([
      {
        assetId: pump.id,
        name: 'Pump',
        partsCost: 20,
        laborHours: 2,
        laborCost: 100,
        totalCost: 120,
      },
      {
        assetId: null,
        name: 'No specific asset',
        partsCost: 0,
        laborHours: 1,
        laborCost: 30,
        totalCost: 30,
      },
      {
        assetId: fan.id,
        name: 'Fan',
        partsCost: 4,
        laborHours: 0,
        laborCost: 0,
        totalCost: 4,
      },
    ]);
    expect(
      report.byType.map(
        (item: { maintenanceType: string }) => item.maintenanceType
      )
    ).toEqual(['corrective', 'unclassified', 'preventive']);
    const wide = await data(
      fixture.request(
        '/maintenance-costs?since=' + encodeURIComponent(iso(-200 * DAY))
      )
    );
    expect(wide.totals.laborCost).toBe(530);
    const fanOnly = await data(
      fixture.request('/maintenance-costs?assetId=' + fan.id)
    );
    expect(fanOnly.totals).toEqual({
      partsCost: 4,
      laborHours: 0,
      laborCost: 0,
      totalCost: 4,
    });
    const empty = await data(
      fixture.request('/maintenance-costs', { cookie: fixture.bob.cookie })
    );
    expect(empty).toMatchObject({
      totals: { totalCost: 0 },
      byAsset: [],
      byType: [],
    });
    for (const query of [
      `since=${encodeURIComponent(iso(0))}&until=${encodeURIComponent(iso(-DAY))}`,
      `since=${encodeURIComponent(iso(-367 * DAY))}`,
      `until=${encodeURIComponent(iso(DAY))}`,
    ]) {
      const response = await fixture.request('/maintenance-costs?' + query);
      expect((await response.json()).error.code, query).toBe(
        'INVALID_DATE_RANGE'
      );
    }
    const foreign = await post(
      '/assets',
      { name: 'B', equipmentType: 'B' },
      fixture.bob.cookie
    );
    expect(
      (await fixture.request('/maintenance-costs?assetId=' + foreign.id)).status
    ).toBe(404);
  });

  it('requires the matching scopes for integrations', async () => {
    const { seal, repair } = await setup();
    const minted = await post('/auth/tokens', {
      name: 'CMMS bridge',
      password: 'Test-only-password-2026',
      scopes: ['work-orders:read', 'work-orders:write'],
      expiresInDays: 1,
    });
    const as = (path: string, method = 'GET', body?: unknown) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        body,
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
    expect((await as('/work-orders/' + repair.id + '/costs')).status).toBe(200);
    expect((await as('/maintenance-costs')).status).toBe(200);
    expect(
      (
        await as('/work-orders/' + repair.id + '/labor', 'POST', {
          technician: 'Bot',
          hours: 1,
        })
      ).status
    ).toBe(201);
    expect(
      (
        await as('/work-orders/' + repair.id + '/parts', 'POST', {
          partId: seal.id,
          quantity: 1,
        })
      ).status
    ).toBe(403);
  });
});
