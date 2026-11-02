// @vitest-environment node
import { expect, it } from 'vitest';
import { configureWebhookDispatch } from './operations';
import { fixture, post, setupExportFixture } from './account-export.fixtures';

setupExportFixture();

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
