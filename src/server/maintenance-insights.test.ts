// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
});
afterEach(() => fixture.db.close());
async function create(path: string, body: unknown, cookie?: string) {
  const response = await fixture.request(path, {
    method: 'POST',
    body,
    cookie,
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
const iso = (offset: number) => new Date(fixture.now() + offset).toISOString();
it('counts active maintenance deadlines at exact boundaries and excludes closed and foreign work', async () => {
  await create('/work-orders', {
    title: 'Overdue',
    priority: 'critical',
    dueAt: iso(-1),
  });
  await create('/work-orders', { title: 'Due now', dueAt: iso(0) });
  await create('/work-orders', { title: 'Due tomorrow', dueAt: iso(86400000) });
  await create('/work-orders', { title: 'Later', dueAt: iso(86400001) });
  await create('/work-orders', { title: 'Unscheduled' });
  const cancelled = await create('/work-orders', {
    title: 'Cancelled',
    priority: 'critical',
    dueAt: iso(-1),
  });
  await fixture.request('/work-orders/' + cancelled.id, {
    method: 'PATCH',
    body: { status: 'cancelled', version: 1 },
  });
  const completed = await create('/work-orders', {
    title: 'Completed',
    priority: 'critical',
    dueAt: iso(-1),
  });
  await fixture.request('/work-orders/' + completed.id, {
    method: 'PATCH',
    body: { status: 'in_progress', version: 1 },
  });
  await fixture.request('/work-orders/' + completed.id, {
    method: 'PATCH',
    body: { status: 'completed', version: 2 },
  });
  await create(
    '/work-orders',
    { title: 'Foreign', priority: 'critical', dueAt: iso(-1) },
    fixture.bob.cookie
  );
  const result = (await (await fixture.request('/summary')).json()).data;
  expect(result.maintenance).toEqual({
    overdue: 1,
    dueNext24Hours: 2,
    critical: 1,
    unscheduled: 1,
  });
  expect(result.openWorkOrders).toBe(5);
  expect(result.generatedAt).toBe(iso(0));
});
it('distinguishes missing, stale, future, current and retired telemetry without cross-account leakage', async () => {
  for (const [name, status, offset] of [
    ['Missing', 'active', null],
    ['Stale', 'maintenance', -86400001],
    ['Future', 'offline', 1],
    ['Current', 'active', 0],
    ['Boundary', 'active', -86400000],
    ['Retired', 'retired', null],
  ] as const) {
    const asset = await create('/assets', {
      name,
      status,
      equipmentType: 'Motor',
    });
    if (offset !== null)
      await create('/assets/' + asset.id + '/telemetry', {
        samples: [{ recordedAt: iso(offset), readings: { temperature: 0 } }],
      });
  }
  await create(
    '/assets',
    { name: 'Foreign', equipmentType: 'Motor' },
    fixture.bob.cookie
  );
  const result = (await (await fixture.request('/summary')).json()).data;
  expect(result.telemetryHealth).toEqual({
    windowHours: 24,
    assetsWithoutRecentSamples: 3,
  });
  expect(result.assetStatus).toEqual({
    active: 3,
    maintenance: 1,
    offline: 1,
    retired: 1,
  });
  const other = (
    await (
      await fixture.request('/summary', { cookie: fixture.bob.cookie })
    ).json()
  ).data;
  expect(other.assets).toBe(1);
  expect(other.telemetryHealth.assetsWithoutRecentSamples).toBe(1);
});
it('combines parameterized maintenance filters, normalizes dates and paginates deterministic due ordering', async () => {
  const asset = await create('/assets', {
    name: 'Motor',
    equipmentType: 'Motor',
  });
  const first = await create('/work-orders', {
    title: 'First',
    priority: 'high',
    assetId: asset.id,
    dueAt: iso(-2000),
  });
  const second = await create('/work-orders', {
    title: 'Second',
    priority: 'high',
    assetId: asset.id,
    dueAt: iso(-1000),
  });
  await create('/work-orders', {
    title: 'Low',
    priority: 'low',
    assetId: asset.id,
    dueAt: iso(-1000),
  });
  await create('/work-orders', {
    title: 'General',
    priority: 'high',
    dueAt: iso(-1000),
  });
  const undated = await create('/work-orders', {
    title: 'Undated',
    priority: 'high',
    assetId: asset.id,
  });
  const query =
    '?priority=high&status=open&assetId=' +
    asset.id +
    '&dueBefore=' +
    encodeURIComponent(iso(0)) +
    '&sort=due&limit=1';
  const page = (await (await fixture.request('/work-orders' + query)).json())
    .data;
  expect(page.total).toBe(2);
  expect(page.items.map((item: { id: string }) => item.id)).toEqual([first.id]);
  const next = (
    await (await fixture.request('/work-orders' + query + '&offset=1')).json()
  ).data;
  expect(next.items[0].id).toBe(second.id);
  const all = (
    await (
      await fixture.request('/work-orders?assetId=' + asset.id + '&sort=due')
    ).json()
  ).data;
  expect(all.items.at(-1).id).toBe(undated.id);
  const foreign = (
    await (
      await fixture.request('/work-orders' + query, {
        cookie: fixture.bob.cookie,
      })
    ).json()
  ).data;
  expect(foreign).toMatchObject({ total: 0, items: [] });
  for (const invalid of [
    'priority=urgent',
    'assetId=bad',
    'dueBefore=bad',
    'sort=priority',
    'status=open%27%20OR%201=1--',
  ]) {
    expect((await fixture.request('/work-orders?' + invalid)).status).toBe(400);
  }
  const cutoff = encodeURIComponent('2026-10-28T02:00:00+02:00');
  expect(
    (
      await (
        await fixture.request(
          '/work-orders?priority=high&assetId=' +
            asset.id +
            '&dueBefore=' +
            cutoff
        )
      ).json()
    ).data.total
  ).toBe(2);
});
