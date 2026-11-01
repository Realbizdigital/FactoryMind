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

type Order = { id: string; version: number; scheduledWeek: string | null };
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  code: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  expect((await value.json()).error.code).toBe(code);
}
const send = (
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  cookie = fixture.alice.cookie
) =>
  fixture.request(path, {
    method,
    cookie,
    ...(body === undefined ? {} : { body }),
  });
const create = (body: Record<string, unknown>): Promise<Order> =>
  data(send('/work-orders', { title: 'Align pump', ...body }));
const patch = (order: Order, body: Record<string, unknown>) =>
  send(
    '/work-orders/' + order.id,
    { version: order.version, ...body },
    'PATCH'
  );
const events = (id: string) =>
  fixture.db
    .prepare(
      "SELECT event, metadata_json FROM audit_events WHERE user_id = ? AND resource_id = ? AND event IN ('work_order.scheduled','work_order.unscheduled') ORDER BY seq"
    )
    .all(fixture.alice.id, id)
    .map((row) => [String(row.event), JSON.parse(String(row.metadata_json))]);

describe('scheduling work orders into weeks', () => {
  it('sets, moves and clears the scheduled week, auditing each change', async () => {
    let order = await create({ scheduledWeek: '2026-W45' });
    expect(order.scheduledWeek).toBe('2026-W45');
    order = await data(patch(order, { priority: 'high' }));
    expect(order.scheduledWeek).toBe('2026-W45');
    order = await data(patch(order, { scheduledWeek: '2026-W53' }));
    expect(order.scheduledWeek).toBe('2026-W53');
    order = await data(patch(order, { scheduledWeek: null }));
    expect(order.scheduledWeek).toBeNull();
    expect(events(order.id)).toEqual([
      ['work_order.scheduled', { week: '2026-W45', previousWeek: null }],
      ['work_order.scheduled', { week: '2026-W53', previousWeek: '2026-W45' }],
      ['work_order.unscheduled', { previousWeek: '2026-W53' }],
    ]);
    const plain = await create({});
    expect(plain.scheduledWeek).toBeNull();
    expect(events(plain.id)).toEqual([]);
  });

  it('keeps the week on finished work and lets it be corrected', async () => {
    let order = await create({ scheduledWeek: '2026-W44' });
    order = await data(patch(order, { status: 'in_progress' }));
    order = await data(patch(order, { status: 'completed' }));
    expect(order.scheduledWeek).toBe('2026-W44');
    order = await data(patch(order, { scheduledWeek: '2026-W43' }));
    expect(order.scheduledWeek).toBe('2026-W43');
  });

  it('accepts only weeks that exist', async () => {
    const order = await create({});
    for (const scheduledWeek of [
      '2025-W53',
      '2026-W00',
      '2026-W54',
      '2026-46',
      'W46',
      '2026-w46',
      46,
    ]) {
      await refused(
        send('/work-orders', { title: 'Bad week', scheduledWeek }),
        400,
        'VALIDATION_ERROR'
      );
      await refused(patch(order, { scheduledWeek }), 400, 'VALIDATION_ERROR');
    }
    await refused(
      send('/work-orders?scheduledWeek=2026-W99'),
      400,
      'VALIDATION_ERROR'
    );
  });

  it('lists the orders of one week, in this account only', async () => {
    const first = await create({
      title: 'Week 46 A',
      scheduledWeek: '2026-W46',
    });
    const second = await create({
      title: 'Week 46 B',
      scheduledWeek: '2026-W46',
    });
    await create({ title: 'Week 47', scheduledWeek: '2026-W47' });
    await create({ title: 'Unscheduled' });
    await data(
      send(
        '/work-orders',
        { title: 'Bob week 46', scheduledWeek: '2026-W46' },
        'POST',
        fixture.bob.cookie
      )
    );
    const listed = await data(send('/work-orders?scheduledWeek=2026-W46'));
    expect(listed.total).toBe(2);
    expect(listed.items.map((item: Order) => item.id).sort()).toEqual(
      [first.id, second.id].sort()
    );
    await refused(
      send(
        '/work-orders/' + first.id,
        { scheduledWeek: '2026-W48', version: 1 },
        'PATCH',
        fixture.bob.cookie
      ),
      404,
      'NOT_FOUND'
    );
  });

  it('needs work-orders:write and the current version', async () => {
    const order = await create({});
    const minted = await data(
      send('/auth/tokens', {
        name: 'Reader',
        password: 'Test-only-password-2026',
        scopes: ['work-orders:read'],
        expiresInDays: 1,
      })
    );
    await refused(
      fixture.request('/work-orders/' + order.id, {
        method: 'PATCH',
        cookie: '',
        origin: '',
        body: { scheduledWeek: '2026-W46', version: 1 },
        headers: { Authorization: 'Bearer ' + minted.secret },
      }),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await data(patch(order, { scheduledWeek: '2026-W46' }));
    await refused(
      patch(order, { scheduledWeek: '2026-W47' }),
      409,
      'VERSION_CONFLICT'
    );
  });
});
