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
  await post('/crafts', { name: 'Mechanical' });
  const own = await post('/technicians', {
    memberId: fixture.alice.id,
    crafts: ['Mechanical'],
  });
  await post('/technicians', { name: 'Hydra Services' });
  await post('/work-orders', {
    title: 'Tension belt',
    assigneeId: own.id,
    priority: 'high',
    craft: 'Mechanical',
    estimatedHours: 3,
    scheduledWeek: '2026-W45',
  });
  await post(
    '/assets',
    { name: 'Foreign', equipmentType: 'X' },
    fixture.bob.cookie
  );
  await fixture.request(`/assets/${asset.id}/isolation-procedure`, {
    method: 'PATCH',
    body: {
      points: [
        {
          energyType: 'electrical',
          location: 'Main isolator',
          method: 'Lock off',
          verification: 'Try start',
        },
      ],
      version: 0,
    },
  });
  const isolated = await post('/work-orders', {
    title: 'Change tooling',
    assetId: asset.id,
  });
  const closed = await post('/permits', { workOrderId: isolated.id });
  await post(`/permits/${closed.id}/close`, { version: 1 });
  const inForce = await post('/permits', { workOrderId: isolated.id });
  await fixture.request(`/assets/${asset.id}/criticality`, {
    method: 'PATCH',
    body: {
      safety: 4,
      environment: 1,
      production: 4,
      cost: 2,
      likelihood: 2,
      version: 0,
    },
  });
  // No order here is critical, so no clock runs on the background dispatcher's time.
  await fixture.request('/sla/targets/critical', {
    method: 'PATCH',
    body: { responseHours: 1, resolutionHours: 4, version: 0 },
  });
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
  expect(snapshot.crafts).toEqual(await single('/crafts'));
  expect(snapshot.technicians).toEqual(await single('/technicians?limit=100'));
  expect(snapshot.technicians.total).toBe(2);
  expect(snapshot.myWork).toEqual(await single('/my-work?limit=100'));
  expect(snapshot.myWork.items[0].title).toBe('Tension belt');
  expect(snapshot.people).toEqual([
    { userId: fixture.alice.id, name: 'alice' },
  ]);
  expect(snapshot.capacity).toEqual(await single('/planning/capacity'));
  expect(snapshot.capacity.weeks).toHaveLength(4);
  expect(snapshot.slaTargets).toEqual(await single('/sla/targets'));
  expect(snapshot.slaTargets.items[0]).toMatchObject({
    priority: 'critical',
    responseHours: 1,
  });
  expect(snapshot.permits).toEqual(
    await single('/permits?status=issued&limit=100')
  );
  expect(snapshot.permits.items.map((item: { id: string }) => item.id)).toEqual(
    [inForce.id]
  );
  expect(snapshot.criticality).toEqual(await single('/reports/criticality'));
  expect(snapshot.criticality.classes[1]).toMatchObject({
    riskClass: 'B',
    items: [{ assetId: asset.id, riskScore: 8 }],
  });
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

it('gives each member their own work and only planners the people to link', async () => {
  const join = async (role: string) => {
    const invite = await post('/account/team/invitations', { role });
    await post(
      '/account/memberships/accept',
      { code: invite.code },
      fixture.bob.cookie
    );
    await post(
      '/account/memberships/active',
      { workspaceId: fixture.alice.id },
      fixture.bob.cookie
    );
  };
  // Carol has an account but is not a member, so she is nobody to link.
  const carol = await fixture.seed('carol@example.test');
  fixture.db
    .prepare('UPDATE users SET name = ? WHERE id = ?')
    .run('Zoe', fixture.alice.id);
  await join('technician');
  const bobs = await post('/technicians', { memberId: fixture.bob.id });
  await post('/work-orders', { title: 'For Bob', assigneeId: bobs.id });
  await post('/work-orders', { title: 'For nobody' });
  const snapshot = async (cookie?: string) =>
    (await (await fixture.request('/account/workspace', { cookie })).json())
      .data;
  const asTechnician = await snapshot(fixture.bob.cookie);
  expect(asTechnician.myWork.technician.id).toBe(bobs.id);
  expect(
    asTechnician.myWork.items.map((item: { title: string }) => item.title)
  ).toEqual(['For Bob']);
  expect(asTechnician.people).toEqual([]);
  const asOwner = await snapshot();
  expect(asOwner.myWork).toMatchObject({ technician: null, items: [] });
  expect(asOwner.people).toEqual([
    { userId: fixture.bob.id, name: 'bob' },
    { userId: fixture.alice.id, name: 'Zoe' },
  ]);
  await fixture.request(`/account/team/members/${fixture.bob.id}`, {
    method: 'PATCH',
    body: { role: 'planner' },
  });
  expect(
    (await snapshot(fixture.bob.cookie)).people.map(
      (person: { name: string }) => person.name
    )
  ).toEqual(['bob', 'Zoe']);
  expect(JSON.stringify(asOwner.people)).not.toContain('@example.test');
  expect(JSON.stringify(asOwner)).not.toContain(carol.id);
});
