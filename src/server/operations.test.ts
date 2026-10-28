// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
async function asset() {
  const response = await fixture.request('/assets', {
    method: 'POST',
    body: { name: 'Motor A', equipmentType: 'Motor', location: 'Line 1' },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
it('creates and versions assets without allowing a stale edit', async () => {
  const value = await asset();
  const response = await fixture.request('/assets/' + value.id, {
    method: 'PATCH',
    body: { status: 'maintenance', version: 1 },
  });
  expect((await response.json()).data.version).toBe(2);
  expect(
    (
      await fixture.request('/assets/' + value.id, {
        method: 'PATCH',
        body: { name: 'Lost update', version: 1 },
      })
    ).status
  ).toBe(409);
  expect(
    (await (await fixture.request('/assets/' + value.id)).json()).data.name
  ).toBe('Motor A');
});
it('rejects foreign assets for reads, edits, telemetry, and work orders', async () => {
  const value = await asset();
  expect(
    (
      await fixture.request('/assets/' + value.id, {
        cookie: fixture.bob.cookie,
      })
    ).status
  ).toBe(404);
  expect(
    (
      await fixture.request('/assets/' + value.id, {
        method: 'PATCH',
        cookie: fixture.bob.cookie,
        body: { name: 'Not mine', version: 1 },
      })
    ).status
  ).toBe(404);
  expect(
    (
      await fixture.request('/assets/' + value.id + '/telemetry', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: {
          samples: [
            {
              recordedAt: new Date(fixture.now()).toISOString(),
              readings: { temperature: 75 },
            },
          ],
        },
      })
    ).status
  ).toBe(404);
  expect(
    (
      await fixture.request('/work-orders', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { assetId: value.id, title: 'Not my asset' },
      })
    ).status
  ).toBe(404);
});
it('ingests and filters timestamped finite readings atomically', async () => {
  const value = await asset();
  const samples = [
    {
      recordedAt: new Date(fixture.now() - 1000).toISOString(),
      readings: { temperature: -5, voltage: 220 },
    },
    {
      recordedAt: new Date(fixture.now()).toISOString(),
      readings: { temperature: 75 },
    },
  ];
  expect(
    (
      await fixture.request('/assets/' + value.id + '/telemetry', {
        method: 'POST',
        body: { samples },
      })
    ).status
  ).toBe(201);
  const response = await fixture.request(
    '/assets/' +
      value.id +
      '/telemetry?since=' +
      encodeURIComponent(samples[1].recordedAt)
  );
  const data = (await response.json()).data;
  expect(data.total).toBe(1);
  expect(data.items[0].readings.temperature).toBe(75);
  expect(
    (
      await fixture.request('/assets/' + value.id + '/telemetry', {
        method: 'POST',
        body: {
          samples: [
            {
              recordedAt: samples[0].recordedAt,
              readings: { temperature: 'hot' },
            },
          ],
        },
      })
    ).status
  ).toBe(400);
});
it('rolls back an entire telemetry batch if any timestamp is invalid', async () => {
  const value = await asset();
  const response = await fixture.request('/assets/' + value.id + '/telemetry', {
    method: 'POST',
    body: {
      samples: [
        {
          recordedAt: new Date(fixture.now()).toISOString(),
          readings: { value: 1 },
        },
        {
          recordedAt: new Date(fixture.now() + 3600000).toISOString(),
          readings: { value: 2 },
        },
      ],
    },
  });
  expect(response.status).toBe(400);
  expect(
    (await (await fixture.request('/assets/' + value.id + '/telemetry')).json())
      .data.total
  ).toBe(0);
});
it('keeps retired assets readable but blocks telemetry ingestion', async () => {
  const value = await asset();
  await fixture.request('/assets/' + value.id, {
    method: 'PATCH',
    body: { status: 'retired', version: 1 },
  });
  expect((await fixture.request('/assets/' + value.id)).status).toBe(200);
  expect(
    (
      await fixture.request('/assets/' + value.id + '/telemetry', {
        method: 'POST',
        body: {
          samples: [
            {
              recordedAt: new Date(fixture.now()).toISOString(),
              readings: { value: 1 },
            },
          ],
        },
      })
    ).status
  ).toBe(409);
});
it('enforces work order lifecycle and prevents conflicting status changes', async () => {
  const value = await asset();
  const created = (
    await (
      await fixture.request('/work-orders', {
        method: 'POST',
        body: {
          assetId: value.id,
          title: 'Inspect bearings',
          priority: 'high',
        },
      })
    ).json()
  ).data;
  expect(created.status).toBe('open');
  const endpoint = '/work-orders/' + created.id;
  expect(
    (
      await fixture.request(endpoint, {
        method: 'PATCH',
        body: { status: 'completed', version: 1 },
      })
    ).status
  ).toBe(409);
  expect(
    (
      await fixture.request(endpoint, {
        method: 'PATCH',
        body: { status: 'in_progress', version: 1 },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await fixture.request(endpoint, {
        method: 'PATCH',
        body: { status: 'completed', version: 1 },
      })
    ).status
  ).toBe(409);
  expect(
    (
      await fixture.request(endpoint, {
        method: 'PATCH',
        body: { status: 'completed', version: 2 },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await fixture.request(endpoint, {
        method: 'PATCH',
        body: { status: 'open', version: 3 },
      })
    ).status
  ).toBe(200);
  expect(
    (await fixture.request(endpoint, { cookie: fixture.bob.cookie })).status
  ).toBe(404);
});
it('summarizes only owned persisted data and isolates audit records', async () => {
  await asset();
  await fixture.request('/work-orders', {
    method: 'POST',
    body: { title: 'General inspection' },
  });
  const summary = (await (await fixture.request('/summary')).json()).data;
  expect(summary.assets).toBe(1);
  expect(summary.openWorkOrders).toBe(1);
  const other = (
    await (
      await fixture.request('/summary', { cookie: fixture.bob.cookie })
    ).json()
  ).data;
  expect(other.assets).toBe(0);
  expect(
    (
      await (
        await fixture.request('/audit', { cookie: fixture.bob.cookie })
      ).json()
    ).data.total
  ).toBe(0);
});
it('supports server-side offline calculations with validated assumptions', async () => {
  const response = await fixture.request('/planning/calculate', {
    method: 'POST',
    body: {
      hours: 1,
      machines: 1,
      cycleSeconds: 60,
      availability: 100,
      performance: 100,
      quality: 100,
      activePower: 10,
      idlePower: 1,
      tariff: 0.2,
    },
  });
  expect((await response.json()).data.goodUnits).toBe(60);
  expect(
    (
      await fixture.request('/planning/calculate', {
        method: 'POST',
        body: { hours: 100 },
      })
    ).status
  ).toBe(400);
});
