// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { backendFixture } from '@/test/backend-fixtures';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
let assetId: string;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const response = await fixture.request('/assets', {
    method: 'POST',
    body: { name: 'Sensor asset', equipmentType: 'Motor' },
  });
  assetId = (await response.json()).data.id;
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
function ingest(
  samples: { recordedAt: string; readings: Record<string, number> }[],
  batchId?: string
) {
  return fixture.request('/assets/' + assetId + '/telemetry', {
    method: 'POST',
    body: { samples, ...(batchId ? { batchId } : {}) },
  });
}
function summary(query = 'metric=temperature&bucket=hour') {
  return fixture.request('/assets/' + assetId + '/telemetry/summary?' + query);
}
it('replays a batch without adding samples or duplicate audit events', async () => {
  const batchId = randomUUID();
  const sample = [
    {
      recordedAt: new Date(fixture.now()).toISOString(),
      readings: { temperature: 20, voltage: 220 },
    },
  ];
  expect((await (await ingest(sample, batchId)).json()).data).toEqual({
    accepted: 1,
    replayed: false,
  });
  const reordered = [
    { ...sample[0], readings: { voltage: 220, temperature: 20 } },
  ];
  expect((await (await ingest(reordered, batchId)).json()).data).toEqual({
    accepted: 1,
    replayed: true,
  });
  expect(
    fixture.db.prepare('SELECT count(*) AS count FROM telemetry').get()!.count
  ).toBe(1);
  expect(
    fixture.db
      .prepare(
        "SELECT count(*) AS count FROM audit_events WHERE event = 'telemetry.ingested'"
      )
      .get()!.count
  ).toBe(1);
});
it('rejects changed payloads under the same batch ID', async () => {
  const batchId = randomUUID();
  const recordedAt = new Date(fixture.now()).toISOString();
  await ingest([{ recordedAt, readings: { temperature: 1 } }], batchId);
  expect(
    (await ingest([{ recordedAt, readings: { temperature: 2 } }], batchId))
      .status
  ).toBe(409);
  expect(
    fixture.db.prepare('SELECT count(*) AS count FROM telemetry').get()!.count
  ).toBe(1);
});
it('does not reserve a replay key when a batch rolls back', async () => {
  const batchId = randomUUID();
  expect(
    (
      await ingest(
        [
          {
            recordedAt: new Date(fixture.now()).toISOString(),
            readings: { temperature: 1 },
          },
          {
            recordedAt: new Date(fixture.now() + 3600000).toISOString(),
            readings: { temperature: 2 },
          },
        ],
        batchId
      )
    ).status
  ).toBe(400);
  expect(
    fixture.db.prepare('SELECT * FROM telemetry_batches').all()
  ).toHaveLength(0);
  expect(
    (
      await ingest(
        [
          {
            recordedAt: new Date(fixture.now()).toISOString(),
            readings: { temperature: 3 },
          },
        ],
        batchId
      )
    ).status
  ).toBe(201);
});
it('keeps requests without batch IDs backward-compatible', async () => {
  const sample = [
    {
      recordedAt: new Date(fixture.now()).toISOString(),
      readings: { temperature: 10 },
    },
  ];
  await ingest(sample);
  await ingest(sample);
  expect(fixture.db.prepare('SELECT * FROM telemetry').all()).toHaveLength(2);
});
it('returns UTC buckets and weights averages by sample count', async () => {
  await ingest([
    { recordedAt: '2026-10-27T22:00:00.000Z', readings: { temperature: 10 } },
    { recordedAt: '2026-10-27T22:30:00.000Z', readings: { temperature: 20 } },
    { recordedAt: '2026-10-27T23:15:00.000Z', readings: { temperature: 60 } },
    { recordedAt: '2026-10-27T23:30:00.000Z', readings: { voltage: 220 } },
  ]);
  const result = (await (await summary()).json()).data;
  expect(result.buckets).toHaveLength(2);
  expect(result.buckets[0]).toMatchObject({
    start: '2026-10-27T22:00:00.000Z',
    count: 2,
    min: 10,
    max: 20,
    average: 15,
  });
  expect(result.totals).toMatchObject({ count: 3, min: 10, max: 60 });
  expect(result.totals.average).toBeCloseTo(30);
});
it('returns null aggregates rather than inventing zero readings', async () => {
  const result = (await (await summary()).json()).data;
  expect(result.totals).toEqual({
    count: 0,
    min: null,
    max: null,
    average: null,
  });
  expect(result.buckets).toEqual([]);
});
it('handles negative values, day buckets, inclusive dates and literal metric names', async () => {
  await ingest([
    {
      recordedAt: '2026-10-27T01:00:00+01:00',
      readings: { 'temp.out"side': -10 },
    },
    {
      recordedAt: '2026-10-27T23:59:59.999Z',
      readings: { 'temp.out"side': 10 },
    },
  ]);
  const query = new URLSearchParams({
    metric: 'temp.out"side',
    bucket: 'day',
    since: '2026-10-27T00:00:00.000Z',
    until: '2026-10-27T23:59:59.999Z',
  });
  const result = (await (await summary(String(query))).json()).data;
  expect(result.buckets).toHaveLength(1);
  expect(result.totals).toEqual({ count: 2, min: -10, max: 10, average: 0 });
});
it.each([
  'metric=temperature&bucket=week',
  'metric=',
  'metric=temperature&since=2026-10-28T00:00:00Z&until=2026-10-27T00:00:00Z',
  'metric=temperature&since=2026-08-01T00:00:00Z',
  'metric=temperature&until=2026-10-28T01:00:00Z',
])('rejects invalid or excessive query %s', async (query) => {
  expect((await summary(query)).status).toBe(400);
});
it('isolates aggregates by account and asset ownership', async () => {
  await ingest([
    {
      recordedAt: new Date(fixture.now()).toISOString(),
      readings: { temperature: 75 },
    },
  ]);
  expect(
    (
      await fixture.request(
        '/assets/' + assetId + '/telemetry/summary?metric=temperature',
        { cookie: fixture.bob.cookie }
      )
    ).status
  ).toBe(404);
});
