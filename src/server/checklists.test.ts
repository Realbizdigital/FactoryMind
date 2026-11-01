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
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, { method, ...(body === undefined ? {} : { body }) });
const order = () =>
  data(send('/work-orders', { title: 'Lockout and inspect' }));
const add = (id: string, description: string, required?: boolean) =>
  data(
    send('/work-orders/' + id + '/checklist', {
      description,
      ...(required === undefined ? {} : { required }),
    })
  );
const setStatus = (id: string, status: string, version: number) =>
  send('/work-orders/' + id, { status, version }, 'PATCH');

describe('checklist items', () => {
  it('appends items in order and reports progress on the work order', async () => {
    const created = await order();
    expect(created.checklist).toEqual({ total: 0, done: 0, requiredOpen: 0 });
    await add(created.id, 'Apply lockout');
    const list = await add(created.id, 'Photograph gauges', false);
    expect(list).toMatchObject({ total: 2, done: 0, requiredOpen: 1 });
    expect(
      list.items.map((item: { position: number; required: boolean }) => [
        item.position,
        item.required,
      ])
    ).toEqual([
      [1, true],
      [2, false],
    ]);
    const ticked = await data(
      send(
        '/work-orders/' + created.id + '/checklist/' + list.items[0].id,
        { done: true, note: 'Tag 114' },
        'PATCH'
      )
    );
    expect(ticked.items[0]).toMatchObject({
      done: true,
      doneAt: new Date(fixture.now()).toISOString(),
      note: 'Tag 114',
    });
    expect(ticked).toMatchObject({ done: 1, requiredOpen: 0 });
    fixture.advance(60000);
    const noted = await data(
      send(
        '/work-orders/' + created.id + '/checklist/' + list.items[0].id,
        { note: 'Tag 115', done: true },
        'PATCH'
      )
    );
    // Ticking again keeps the original completion time.
    expect(noted.items[0].doneAt).toBe(ticked.items[0].doneAt);
    const fetched = await data(fixture.request('/work-orders/' + created.id));
    expect(fetched.checklist).toEqual({ total: 2, done: 1, requiredOpen: 0 });
    const listed = await data(fixture.request('/work-orders'));
    expect(listed.items[0].checklist).toEqual({
      total: 2,
      done: 1,
      requiredOpen: 0,
    });
  });

  it('blocks completion until required items are done', async () => {
    const created = await order();
    const list = await add(created.id, 'Apply lockout');
    await add(created.id, 'Verify zero energy');
    await add(created.id, 'Optional photo', false);
    await data(setStatus(created.id, 'in_progress', 1));
    const blocked = await setStatus(created.id, 'completed', 2);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toEqual({
      code: 'CHECKLIST_INCOMPLETE',
      message: '2 required checklist items are not done.',
    });
    await data(
      send(
        '/work-orders/' + created.id + '/checklist/' + list.items[0].id,
        { done: true },
        'PATCH'
      )
    );
    const second = (
      await data(fixture.request('/work-orders/' + created.id + '/checklist'))
    ).items[1];
    const oneLeft = await setStatus(created.id, 'completed', 2);
    expect((await oneLeft.json()).error.message).toBe(
      '1 required checklist item is not done.'
    );
    await data(
      send(
        '/work-orders/' + created.id + '/checklist/' + second.id,
        { done: true },
        'PATCH'
      )
    );
    const completed = await data(setStatus(created.id, 'completed', 2));
    expect(completed).toMatchObject({
      status: 'completed',
      checklist: { done: 2, requiredOpen: 0 },
    });
  });

  it('locks the checklist of closed orders and validates input', async () => {
    const created = await order();
    const list = await add(created.id, 'Inspect guard');
    const path = '/work-orders/' + created.id + '/checklist';
    for (const body of [
      { description: '' },
      { description: 'x', extra: 1 },
      { description: 'x'.repeat(201) },
    ])
      expect((await send(path, body)).status, JSON.stringify(body)).toBe(400);
    expect(
      (await send(path + '/' + list.items[0].id, {}, 'PATCH')).status
    ).toBe(400);
    expect(
      (await send(path + '/' + crypto.randomUUID(), { done: true }, 'PATCH'))
        .status
    ).toBe(404);
    await data(setStatus(created.id, 'cancelled', 1));
    for (const response of [
      await send(path, { description: 'Late' }),
      await send(path + '/' + list.items[0].id, { done: true }, 'PATCH'),
      await send(path + '/' + list.items[0].id, undefined, 'DELETE'),
    ]) {
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('ORDER_CLOSED');
    }
    expect((await data(fixture.request(path))).total).toBe(1);
  });

  it('deletes items, keeps positions unique and caps the list at 50', async () => {
    const created = await order();
    const path = '/work-orders/' + created.id + '/checklist';
    const first = await add(created.id, 'One');
    await add(created.id, 'Two');
    const removed = await data(
      send(path + '/' + first.items[0].id, undefined, 'DELETE')
    );
    expect(
      removed.items.map((item: { description: string }) => item.description)
    ).toEqual(['Two']);
    const third = await add(created.id, 'Three');
    expect(
      third.items.map((item: { position: number }) => item.position)
    ).toEqual([2, 3]);
    for (let index = 0; index < 48; index += 1)
      await add(created.id, 'Step ' + index);
    const full = await send(path, { description: 'Too many' });
    expect(full.status).toBe(409);
    expect((await full.json()).error.code).toBe('CHECKLIST_LIMIT');
    const events = (await data(fixture.request('/audit?limit=100'))).items.map(
      (item: { event: string }) => item.event
    );
    expect(events).toEqual(
      expect.arrayContaining(['checklist.item_added', 'checklist.item_removed'])
    );
  });

  it('isolates accounts and enforces work-order scopes', async () => {
    const created = await order();
    const list = await add(created.id, 'Mine');
    expect(
      (
        await fixture.request('/work-orders/' + created.id + '/checklist', {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
    const minted = await data(
      send('/auth/tokens', {
        name: 'Reader',
        password: 'Test-only-password-2026',
        scopes: ['work-orders:read'],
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
    expect((await as('/work-orders/' + created.id + '/checklist')).status).toBe(
      200
    );
    expect(
      (
        await as(
          '/work-orders/' + created.id + '/checklist/' + list.items[0].id,
          'PATCH',
          { done: true }
        )
      ).status
    ).toBe(403);
  });
});

describe('schedule checklist templates', () => {
  it('copies the template into every generated order', async () => {
    const schedule = await data(
      send('/maintenance-schedules', {
        title: 'Monthly guard inspection',
        intervalDays: 30,
        firstDueAt: new Date(fixture.now() - 86400000).toISOString(),
        checklist: [
          { description: 'Check interlocks' },
          { description: 'Clean sensors', required: false },
        ],
      })
    );
    expect(schedule.checklist).toEqual([
      { description: 'Check interlocks', required: true },
      { description: 'Clean sensors', required: false },
    ]);
    const run = await data(send('/maintenance-schedules/run'));
    const generated = run.generated[0].workOrderId;
    const list = await data(
      fixture.request('/work-orders/' + generated + '/checklist')
    );
    expect(
      list.items.map(
        (item: { description: string; required: boolean; done: boolean }) => [
          item.description,
          item.required,
          item.done,
        ]
      )
    ).toEqual([
      ['Check interlocks', true, false],
      ['Clean sensors', false, false],
    ]);
    const edited = await data(
      send(
        '/maintenance-schedules/' + schedule.id,
        { checklist: [{ description: 'New step' }], version: 2 },
        'PATCH'
      )
    );
    expect(edited.checklist).toEqual([
      { description: 'New step', required: true },
    ]);
    // Existing orders keep the checklist they were generated with.
    expect(
      (await data(fixture.request('/work-orders/' + generated + '/checklist')))
        .total
    ).toBe(2);
    expect(
      (
        await send('/maintenance-schedules', {
          title: 'Too long',
          intervalDays: 7,
          firstDueAt: new Date(fixture.now()).toISOString(),
          checklist: Array.from({ length: 51 }, (_, index) => ({
            description: 'Step ' + index,
          })),
        })
      ).status
    ).toBe(400);
  });
});
