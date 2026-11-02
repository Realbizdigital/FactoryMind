// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
import { transaction } from './database';
import { configureWebhookDispatch } from './operations';
import { EXPORT_AUDIT_LIMIT, EXPORT_TELEMETRY_LIMIT } from './account-export';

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

it('downloads every owned record and nothing from other accounts', async () => {
  const asset = await post('/assets', { name: 'Kiln', equipmentType: 'Kiln' });
  await post(
    '/assets',
    { name: 'Foreign', equipmentType: 'Kiln' },
    fixture.bob.cookie
  );
  await post('/work-orders', { title: 'Reline kiln', assetId: asset.id });
  await post('/reports', reportDraft);
  await post('/alert-rules', {
    assetId: asset.id,
    name: 'Hot kiln',
    metric: 'temperature',
    operator: 'gt',
    threshold: 1000,
  });
  await post('/maintenance-schedules', {
    title: 'Inspect burners',
    intervalDays: 30,
    firstDueAt: new Date(fixture.now() + 86400000).toISOString(),
  });
  const brick = await post('/parts', {
    sku: 'REF-1',
    name: 'Refractory brick',
    initialQuantity: 50,
    unitCost: 2,
  });
  const purchase = await post('/purchase-orders', {
    supplier: 'Kiln Supplies',
    supplierEmail: 'orders@kiln.example',
    lines: [{ partId: brick.id, quantity: 100, unitCost: 2.5 }],
  });
  const reported = await post('/work-requests', {
    assetId: asset.id,
    title: 'Door seal glowing',
    location: 'Kiln door',
    urgency: 'urgent',
  });
  const declined = await post('/work-requests', { title: 'Paint the kiln' });
  await post(`/work-requests/${declined.id}/decline`, {
    version: 1,
    reason: 'Cosmetic',
  });
  await post('/work-requests', { title: 'Not exported' }, fixture.bob.cookie);
  const order = (await (await fixture.request('/work-orders')).json()).data
    .items[0];
  await post('/work-orders/' + order.id + '/labor', {
    technician: 'Ana',
    hours: 1.5,
    hourlyRate: 30,
  });
  await post('/work-orders/' + order.id + '/checklist', {
    description: 'Cool kiln below 50 C',
  });
  await post('/assets/' + asset.id + '/telemetry', {
    samples: [
      {
        recordedAt: new Date(fixture.now()).toISOString(),
        readings: { temperature: 1200 },
      },
    ],
  });
  const minted = await post('/auth/tokens', {
    name: 'Collector',
    password: 'Test-only-password-2026',
    scopes: ['telemetry:write'],
    expiresInDays: 1,
  });
  const hook = await post('/account/webhooks', {
    name: 'Pager',
    url: 'https://hooks.example.com/pager',
    events: ['alert.opened'],
    password: 'Test-only-password-2026',
  });
  const response = await fixture.request('/account/export');
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Disposition')).toContain(
    'factorymind-account-export.json'
  );
  // Like every read: the browser that downloads it may keep it, never a shared cache.
  expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
  expect(response.headers.get('Vary')).toBe('Authorization, Cookie');
  const text = await response.text();
  const document = JSON.parse(text);
  expect(document).toMatchObject({
    format: 'factorymind.account-export',
    formatVersion: 1,
    account: { id: fixture.alice.id, email: fixture.alice.email },
    telemetry: { truncated: false },
    audit: { truncated: false },
  });
  expect(document.assets.map((item: { name: string }) => item.name)).toEqual([
    'Kiln',
  ]);
  expect(document.workOrders[0].title).toBe('Reline kiln');
  expect(document.reports[0].title).toBe(reportDraft.title);
  expect(document.alertRules[0].name).toBe('Hot kiln');
  expect(document.alerts[0]).toMatchObject({ status: 'open', lastValue: 1200 });
  expect(document.maintenanceSchedules[0].title).toBe('Inspect burners');
  expect(document.telemetry.items[0].readings).toEqual({ temperature: 1200 });
  expect(document.apiTokens[0].name).toBe('Collector');
  expect(document.parts[0]).toMatchObject({ sku: 'REF-1', onHand: 50 });
  expect(document.partTransactions).toMatchObject({
    truncated: false,
    items: [{ kind: 'receive', quantity: 50, balanceAfter: 50 }],
  });
  expect(document.purchaseOrders).toMatchObject([
    {
      id: purchase.id,
      number: 'PO-000001',
      supplier: 'Kiln Supplies',
      supplierEmail: 'orders@kiln.example',
      status: 'draft',
      totalCost: 250,
    },
  ]);
  expect(document.purchaseOrderLines).toEqual({
    truncated: false,
    items: [
      {
        id: purchase.lines[0].id,
        purchaseOrderId: purchase.id,
        partId: brick.id,
        position: 1,
        quantity: 100,
        unitCost: 2.5,
        receivedQuantity: 0,
      },
    ],
  });
  expect(document.workRequests).toMatchObject([
    {
      id: reported.id,
      number: 'WR-000001',
      title: 'Door seal glowing',
      location: 'Kiln door',
      status: 'open',
      requestedByName: 'alice',
    },
    {
      id: declined.id,
      number: 'WR-000002',
      status: 'declined',
      decisionNote: 'Cosmetic',
    },
  ]);
  expect(document.laborEntries).toMatchObject({
    truncated: false,
    items: [{ workOrderId: order.id, technician: 'Ana', hours: 1.5 }],
  });
  expect(document.checklistItems).toMatchObject({
    truncated: false,
    items: [
      {
        workOrderId: order.id,
        position: 1,
        description: 'Cool kiln below 50 C',
        required: true,
        doneAt: null,
      },
    ],
  });
  expect(document.webhooks).toMatchObject([
    { name: 'Pager', secretPrefix: hook.secret.slice(0, 12) },
  ]);
  expect(text).not.toContain(hook.secret);
  expect(text).not.toContain(minted.secret);
  expect(text).not.toContain('password_hash');
  expect(text).not.toContain('token_hash');
  expect(text).not.toContain(fixture.alice.token);
  expect(text).not.toContain('Foreign');
  expect(
    (await (await fixture.request('/audit')).json()).data.items.some(
      (item: { event: string }) => item.event === 'account.exported'
    )
  ).toBe(true);
});

it('exports crafts, technicians and assignments without other workspaces', async () => {
  const mechanical = await post('/crafts', { name: 'Mechanical' });
  await post('/crafts', { name: 'Welding' }, fixture.bob.cookie);
  const own = await post('/technicians', {
    memberId: fixture.alice.id,
    crafts: ['Mechanical'],
    weeklyHours: 30,
  });
  fixture.advance(1000);
  const contractor = await post('/technicians', { name: 'Hydra Services' });
  await post('/technicians', { name: 'Bob crew' }, fixture.bob.cookie);
  const order = await post('/work-orders', {
    title: 'Replace belt',
    assigneeId: own.id,
    craft: 'Mechanical',
    estimatedHours: 2,
  });
  const document = JSON.parse(
    await (await fixture.request('/account/export')).text()
  );
  expect(document.crafts).toEqual([{ ...mechanical, technicians: 1 }]);
  expect(document.technicians).toMatchObject([
    {
      id: own.id,
      kind: 'member',
      name: 'alice',
      crafts: ['Mechanical'],
      weeklyHours: 30,
      openOrders: 1,
      openEstimatedHours: 2,
    },
    { id: contractor.id, kind: 'contractor', name: 'Hydra Services' },
  ]);
  expect(document.workOrders).toMatchObject([
    {
      id: order.id,
      assigneeId: own.id,
      assigneeName: 'alice',
      craft: 'Mechanical',
      estimatedHours: 2,
    },
  ]);
  expect(JSON.stringify(document)).not.toMatch(/Welding|Bob crew/);
});

it('exports planned weeks and the planned work of schedules and meter plans', async () => {
  await post('/crafts', { name: 'Mechanical' });
  const press = await post('/assets', {
    name: 'Press',
    equipmentType: 'Press',
  });
  const schedule = await post('/maintenance-schedules', {
    title: 'Grease press',
    intervalDays: 30,
    firstDueAt: new Date(fixture.now() + 86400000).toISOString(),
    craft: 'Mechanical',
    estimatedHours: 1.5,
  });
  const plan = await post('/meter-plans', {
    assetId: press.id,
    title: 'Replace seals',
    metric: 'strokes',
    interval: 100000,
    estimatedHours: 6,
  });
  const foreign = await post(
    '/assets',
    { name: 'Foreign press', equipmentType: 'Press' },
    fixture.bob.cookie
  );
  const bobs = await post(
    '/meter-plans',
    { assetId: foreign.id, title: 'Not mine', metric: 'x', interval: 1 },
    fixture.bob.cookie
  );
  expect(bobs.title).toBe('Not mine');
  const order = await post('/work-orders', {
    title: 'Align press',
    scheduledWeek: '2026-W46',
  });
  const document = JSON.parse(
    await (await fixture.request('/account/export')).text()
  );
  expect(document.maintenanceSchedules).toMatchObject([
    { id: schedule.id, craft: 'Mechanical', estimatedHours: 1.5 },
  ]);
  expect(document.meterPlans).toEqual([plan]);
  expect(document.workOrders).toMatchObject([
    { id: order.id, scheduledWeek: '2026-W46' },
  ]);
});

it("exports each priority's targets and each order's clocks", async () => {
  // The clocks are measured on the fixture's time, not the background dispatcher's.
  const restore = configureWebhookDispatch({ automatic: false });
  try {
    const patch = (cookie: string, responseHours: number) =>
      fixture.request('/sla/targets/high', {
        method: 'PATCH',
        cookie,
        body: { responseHours, resolutionHours: 24, version: 0 },
      });
    expect((await patch(fixture.alice.cookie, 2)).status).toBe(200);
    const order = await post('/work-orders', {
      title: 'Seal leaking',
      priority: 'high',
    });
    expect((await patch(fixture.bob.cookie, 8)).status).toBe(200);
    fixture.advance(3 * 3600000);
    const document = JSON.parse(
      await (await fixture.request('/account/export')).text()
    );
    expect(document.slaTargets).toEqual(
      (await (await fixture.request('/sla/targets')).json()).data.items
    );
    expect(document.slaTargets).toHaveLength(4);
    expect(document.slaTargets[1]).toMatchObject({
      priority: 'high',
      responseHours: 2,
      version: 1,
    });
    expect(document.workOrders).toMatchObject([
      {
        id: order.id,
        sla: {
          response: { state: 'breached', dueAt: order.sla.response.dueAt },
          resolution: { state: 'on_track' },
        },
      },
    ]);
  } finally {
    restore();
  }
});

it('exports each asset with its criticality assessment', async () => {
  const kiln = await post('/assets', { name: 'Kiln', equipmentType: 'Kiln' });
  fixture.advance(1000);
  await post('/assets', { name: 'Dryer', equipmentType: 'Dryer' });
  const assess = (assetId: string, cookie?: string) =>
    fixture.request(`/assets/${assetId}/criticality`, {
      method: 'PATCH',
      cookie,
      body: {
        safety: 3,
        environment: 4,
        production: 5,
        cost: 4,
        likelihood: 3,
        note: 'Kiln stop halts the line',
        version: 0,
      },
    });
  const assessed = (await (await assess(kiln.id)).json()).data;
  const foreign = await post(
    '/assets',
    { name: 'Foreign kiln', equipmentType: 'Kiln' },
    fixture.bob.cookie
  );
  expect((await assess(foreign.id, fixture.bob.cookie)).status).toBe(200);
  const document = await (await fixture.request('/account/export')).json();
  expect(
    document.assets.map((asset: { name: string; criticality: unknown }) => [
      asset.name,
      asset.criticality,
    ])
  ).toEqual([
    ['Kiln', assessed],
    ['Dryer', null],
  ]);
  expect(assessed).toMatchObject({
    riskClass: 'A',
    note: 'Kiln stop halts the line',
  });
});

it('exports isolation procedures, permits and their isolation records', async () => {
  const restore = configureWebhookDispatch({ automatic: false });
  try {
    const press = await post('/assets', {
      name: 'Press 4',
      equipmentType: 'Press',
    });
    const points = [
      {
        energyType: 'electrical',
        location: 'MCC-3, bucket 12',
        method: 'Open the breaker, fit a lock and tag',
        verification: 'Press start; nothing moves',
      },
      {
        energyType: 'hydraulic',
        location: 'Valve HV-2',
        method: 'Close the valve and bleed to tank',
        verification: 'Gauge PI-2 reads 0 bar',
      },
    ];
    const procedure = (
      await (
        await fixture.request(`/assets/${press.id}/isolation-procedure`, {
          method: 'PATCH',
          body: { points, version: 0 },
        })
      ).json()
    ).data;
    const order = await post('/work-orders', {
      title: 'Replace die',
      assetId: press.id,
    });
    const first = await post('/permits', { workOrderId: order.id });
    await post(`/permits/${first.id}/close`, { version: 1 });
    const second = await post('/permits', { workOrderId: order.id });
    await post(`/permits/${second.id}/steps`, {
      position: 1,
      step: 'applied',
      by: 'Ana Ruiz',
      version: 1,
    });
    // Bob's own workspace stays out of Alice's export.
    const foreign = await post(
      '/assets',
      { name: 'Foreign', equipmentType: 'Press' },
      fixture.bob.cookie
    );
    await fixture.request(`/assets/${foreign.id}/isolation-procedure`, {
      method: 'PATCH',
      cookie: fixture.bob.cookie,
      body: { points, version: 0 },
    });
    const document = await (await fixture.request('/account/export')).json();
    expect(document.isolationProcedures).toEqual([procedure]);
    const current = (
      await (await fixture.request('/permits/' + second.id)).json()
    ).data;
    const { isolations, ...record } = current;
    expect(document.permits).toEqual([
      expect.objectContaining({ id: first.id, status: 'closed' }),
      record,
    ]);
    expect(document.permits[0]).not.toHaveProperty('isolations');
    expect(document.permitIsolations).toEqual({
      truncated: false,
      items: [
        ...isolations.map((item: object) => ({
          permitId: second.id,
          ...item,
        })),
        ...first.isolations.map((item: object) => ({
          permitId: first.id,
          ...item,
        })),
      ],
    });
    expect(document.permitIsolations.items[0].applied).toMatchObject({
      by: 'Ana Ruiz',
      recordedBy: 'alice',
    });
  } finally {
    restore();
  }
});

it('bounds large histories and limits repeated exports', async () => {
  const asset = await post('/assets', { name: 'Fan', equipmentType: 'Fan' });
  const stamp = new Date(fixture.now()).toISOString();
  transaction(fixture.db, () => {
    for (let index = 0; index <= EXPORT_TELEMETRY_LIMIT; index += 1)
      fixture.db
        .prepare('INSERT INTO telemetry VALUES (?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), fixture.alice.id, asset.id, stamp, stamp, '{"v":1}');
    for (let index = 0; index <= EXPORT_AUDIT_LIMIT; index += 1)
      fixture.db
        .prepare(
          "INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at) VALUES (?, ?, 'fixture', NULL, '{}', ?)"
        )
        .run(randomUUID(), fixture.alice.id, stamp);
  });
  const document = await (await fixture.request('/account/export')).json();
  expect(document.telemetry).toMatchObject({ truncated: true });
  expect(document.telemetry.items).toHaveLength(EXPORT_TELEMETRY_LIMIT);
  expect(document.audit.items).toHaveLength(EXPORT_AUDIT_LIMIT);
  expect(document.audit.truncated).toBe(true);
  for (let attempt = 0; attempt < 4; attempt += 1)
    expect((await fixture.request('/account/export')).status).toBe(200);
  expect((await fixture.request('/account/export')).status).toBe(429);
});

it('requires a browser session', async () => {
  expect(
    (await fixture.request('/account/export', { cookie: '' })).status
  ).toBe(401);
  const minted = await post('/auth/tokens', {
    name: 'Reader',
    password: 'Test-only-password-2026',
    scopes: ['assets:read'],
    expiresInDays: 1,
  });
  const response = await fixture.request('/account/export', {
    cookie: '',
    origin: '',
    headers: { Authorization: 'Bearer ' + minted.secret },
  });
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe('SESSION_REQUIRED');
});

it('refuses exports started from another site without spending the budget', async () => {
  for (const site of ['cross-site', 'same-site'])
    expect(
      (
        await fixture.request('/account/export', {
          headers: { 'sec-fetch-site': site },
        })
      ).status
    ).toBe(403);
  for (const site of ['same-origin', 'none'])
    expect(
      (
        await fixture.request('/account/export', {
          headers: { 'sec-fetch-site': site },
        })
      ).status
    ).toBe(200);
  for (let attempt = 0; attempt < 3; attempt += 1)
    expect((await fixture.request('/account/export')).status).toBe(200);
  expect((await fixture.request('/account/export')).status).toBe(429);
});

it('reads every table inside one transaction', async () => {
  const statements: string[] = [];
  const exec = fixture.db.exec.bind(fixture.db);
  vi.spyOn(fixture.db, 'exec').mockImplementation((sql: string) => {
    statements.push(sql);
    return exec(sql);
  });
  expect((await fixture.request('/account/export')).status).toBe(200);
  // The API request budget, the export budget, then one snapshot with its audit event.
  expect(statements.filter((sql) => sql.startsWith('BEGIN'))).toHaveLength(3);
  expect(statements.at(-1)).toBe('COMMIT');
});
