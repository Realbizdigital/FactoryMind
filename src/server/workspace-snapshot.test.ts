// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const post = async (path: string, body: unknown, cookie?: string) =>
  (await (await fixture.request(path, { method: 'POST', body, cookie })).json())
    .data;

it('returns every workspace list with the same content as the individual endpoints', async () => {
  const asset = await post('/assets', {
    name: 'Press',
    equipmentType: 'Press',
  });
  await post('/work-orders', { title: 'Inspect press', assetId: asset.id });
  await post('/reports', reportDraft);
  await post('/alert-rules', {
    assetId: asset.id,
    name: 'Hot',
    metric: 'temperature',
    operator: 'gt',
    threshold: 1,
  });
  await post('/assets/' + asset.id + '/telemetry', {
    samples: [
      {
        recordedAt: new Date(fixture.now()).toISOString(),
        readings: { temperature: 5 },
      },
    ],
  });
  await post('/maintenance-schedules', {
    title: 'Grease',
    intervalDays: 7,
    firstDueAt: new Date(fixture.now() + 86400000).toISOString(),
  });
  const pin = await post('/parts', {
    sku: 'P-1',
    name: 'Pin',
    initialQuantity: 3,
  });
  await post('/purchase-orders', {
    supplier: 'Acme',
    lines: [{ partId: pin.id, quantity: 10 }],
  });
  await post('/work-requests', { title: 'Squeaky door', urgency: 'low' });
  const urgent = await post('/work-requests', {
    assetId: asset.id,
    title: 'Press ram drifting',
    urgency: 'urgent',
  });
  const decided = await post('/work-requests', { title: 'Wobbly chair' });
  await post(`/work-requests/${decided.id}/decline`, {
    version: 1,
    reason: 'Not maintenance',
  });
  await post(
    '/assets',
    { name: 'Foreign', equipmentType: 'X' },
    fixture.bob.cookie
  );
  const response = await fixture.request('/account/workspace');
  expect(response.status).toBe(200);
  const snapshot = (await response.json()).data;
  const single = async (path: string) =>
    (await (await fixture.request(path)).json()).data;
  expect(snapshot.assets).toEqual(await single('/assets?limit=100'));
  expect(snapshot.workOrders).toEqual(await single('/work-orders?limit=100'));
  expect(snapshot.reports).toEqual(await single('/reports?limit=100'));
  expect(snapshot.alertRules).toEqual(await single('/alert-rules?limit=100'));
  expect(snapshot.alerts).toEqual(
    await single('/alerts?status=active&limit=100')
  );
  expect(snapshot.maintenanceSchedules).toEqual(
    await single('/maintenance-schedules?limit=100')
  );
  expect(snapshot.parts).toEqual(await single('/parts?limit=100'));
  expect(snapshot.purchaseOrders).toEqual(
    await single('/purchase-orders?limit=100')
  );
  expect(snapshot.purchaseOrders.total).toBe(1);
  expect(snapshot.workRequests).toEqual(
    await single('/work-requests?status=open&sort=triage&limit=100')
  );
  expect(snapshot.workRequests.total).toBe(2);
  expect(snapshot.workRequests.items[0].id).toBe(urgent.id);
  expect(snapshot.summary).toEqual(await single('/summary'));
  expect(snapshot.audit.limit).toBe(20);
  expect(
    snapshot.assets.items.map((item: { name: string }) => item.name)
  ).toEqual(['Press']);
});

it('costs one request against the account budget and needs a browser session', async () => {
  const counter = () =>
    Number(
      fixture.db
        .prepare(
          "SELECT coalesce(sum(count), 0) AS total FROM rate_counters WHERE scope = 'api' AND subject = ?"
        )
        .get(fixture.alice.id)!.total
    );
  const before = counter();
  await fixture.request('/account/workspace');
  expect(counter()).toBe(before + 1);
  const minted = await post('/auth/tokens', {
    name: 'Reader',
    password: 'Test-only-password-2026',
    scopes: ['assets:read', 'summary:read'],
    expiresInDays: 1,
  });
  const denied = await fixture.request('/account/workspace', {
    cookie: '',
    origin: '',
    headers: { Authorization: 'Bearer ' + minted.secret },
  });
  expect(denied.status).toBe(403);
  expect((await denied.json()).error.code).toBe('SESSION_REQUIRED');
  expect(
    (await fixture.request('/account/workspace', { cookie: '' })).status
  ).toBe(401);
});
