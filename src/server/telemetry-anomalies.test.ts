// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import {
  ANOMALY_RESULT_LIMIT,
  ANOMALY_SAMPLE_LIMIT,
  screenMetrics,
} from './telemetry-anomalies';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function asset(cookie?: string) {
  return (
    await (
      await fixture.request('/assets', {
        method: 'POST',
        cookie,
        body: { name: 'Pump', equipmentType: 'Pump' },
      })
    ).json()
  ).data;
}
const at = (hoursAgo: number) =>
  new Date(fixture.now() - hoursAgo * 3600000).toISOString();
async function store(target: { id: string }, values: number[]) {
  const response = await fixture.request(
    '/assets/' + target.id + '/telemetry',
    {
      method: 'POST',
      body: {
        samples: values.map((value, index) => ({
          recordedAt: at(values.length - index),
          readings: { vibration: value, other: 1 },
        })),
      },
    }
  );
  expect(response.status).toBe(201);
}
function analyze(assetId: string, query = 'metric=vibration', cookie?: string) {
  return fixture.request(
    '/assets/' + assetId + '/telemetry/anomalies?' + query,
    { cookie }
  );
}

it('scores a spike against the window baseline and fits a trend', async () => {
  const value = await asset();
  await store(value, [1, 1.1, 0.9, 1, 1.05, 0.95, 1, 1.1, 9, 1]);
  const response = await analyze(value.id);
  expect(response.status).toBe(200);
  const data = (await response.json()).data;
  expect(data).toMatchObject({
    assetId: value.id,
    metric: 'vibration',
    cutoff: 3.5,
    sampleCount: 10,
    truncated: false,
    anomalyCount: 1,
    since: new Date(fixture.now() - 7 * 86400000).toISOString(),
    until: new Date(fixture.now()).toISOString(),
  });
  expect(data.baseline).toMatchObject({ count: 10, median: 1, method: 'mad' });
  expect(data.anomalies).toEqual([
    {
      at: at(2),
      value: 9,
      score: expect.any(Number),
      direction: 'high',
    },
  ]);
  expect(data.trend.slopePerHour).toEqual(expect.any(Number));
});

it('applies cutoff, projection and explicit range parameters', async () => {
  const value = await asset();
  await store(value, [10, 11, 12, 13, 14, 15, 16, 17]);
  const data = (
    await (
      await analyze(
        value.id,
        'metric=vibration&cutoff=10&projectTo=20&since=' +
          encodeURIComponent(at(24)) +
          '&until=' +
          encodeURIComponent(at(0))
      )
    ).json()
  ).data;
  expect(data.cutoff).toBe(10);
  expect(data.trend.slopePerHour).toBeCloseTo(1, 9);
  expect(data.trend.rSquared).toBeCloseTo(1, 9);
  expect(data.trend.projectedCrossingAt).toBe(at(-2));
  for (const query of [
    'metric=vibration&cutoff=1',
    'metric=vibration&cutoff=11',
    'metric=',
    'metric=vibration&extra=1',
    'metric=vibration&projectTo=abc',
  ])
    expect((await analyze(value.id, query)).status, query).toBe(400);
  for (const query of [
    `metric=vibration&since=${encodeURIComponent(at(1))}&until=${encodeURIComponent(at(2))}`,
    `metric=vibration&since=${encodeURIComponent(at(32 * 24))}`,
    `metric=vibration&until=${encodeURIComponent(at(-1))}`,
  ]) {
    const response = await analyze(value.id, query);
    expect(response.status, query).toBe(400);
    expect((await response.json()).error.code).toBe('INVALID_DATE_RANGE');
  }
});

it('returns an insufficient baseline for unknown metrics and isolates accounts', async () => {
  const value = await asset();
  await store(value, [1, 2]);
  const data = (await (await analyze(value.id, 'metric=missing')).json()).data;
  expect(data).toMatchObject({
    sampleCount: 0,
    anomalyCount: 0,
    anomalies: [],
    trend: null,
    baseline: { count: 0, method: 'insufficient' },
  });
  expect(
    (await analyze(value.id, 'metric=vibration', fixture.bob.cookie)).status
  ).toBe(404);
});

it('bounds the analyzed samples and returned anomalies', async () => {
  const value = await asset();
  const received = new Date(fixture.now()).toISOString();
  transaction(fixture.db, () => {
    for (let index = 0; index <= ANOMALY_SAMPLE_LIMIT; index += 1)
      fixture.db.prepare('INSERT INTO telemetry VALUES (?, ?, ?, ?, ?, ?)').run(
        randomUUID(),
        fixture.alice.id,
        value.id,
        new Date(fixture.now() - (index + 1) * 1000).toISOString(),
        received,
        JSON.stringify({
          vibration: index % 8 === 0 ? 100 + index : (index % 3) + 1,
        })
      );
  });
  const data = (await (await analyze(value.id)).json()).data;
  expect(data.sampleCount).toBe(ANOMALY_SAMPLE_LIMIT);
  expect(data.truncated).toBe(true);
  expect(data.anomalyCount).toBeGreaterThan(ANOMALY_RESULT_LIMIT);
  expect(data.anomalies).toHaveLength(ANOMALY_RESULT_LIMIT);
  const times = data.anomalies.map((item: { at: string }) => item.at);
  expect(times).toEqual([...times].sort());
  // The strongest (largest) spikes are kept when results are capped.
  expect(
    Math.min(...data.anomalies.map((item: { value: number }) => item.value))
  ).toBeGreaterThan(100 + ANOMALY_SAMPLE_LIMIT - ANOMALY_RESULT_LIMIT * 8 - 8);
});

it('is available to asset-bound telemetry readers', async () => {
  const value = await asset();
  const minted = await fixture.request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Analyzer',
      password: 'Test-only-password-2026',
      scopes: ['telemetry:read'],
      expiresInDays: 1,
      assetId: value.id,
    },
  });
  const secret = (await minted.json()).data.secret;
  const response = await fixture.request(
    '/assets/' + value.id + '/telemetry/anomalies?metric=vibration',
    { cookie: '', origin: '', headers: { Authorization: 'Bearer ' + secret } }
  );
  expect(response.status).toBe(200);
});

it('screens several metrics at once, each against its own baseline', () => {
  const at = '2026-10-28T00:00:00.000Z';
  const series = (metric: string, values: number[]) =>
    values.map((value) => ({ metric, at, value }));
  // 9 is ordinary among pressures but far out among temperatures.
  const readings = [
    ...series('temperature', [20, 21, 22, 21, 20, 21, 22, 21, 9]),
    ...series('pressure', [9, 8, 10, 9, 8, 10, 9, 8, 10]),
    ...series('flow', [1, 2, 300]),
  ];
  expect(screenMetrics(readings, 4)).toEqual([
    { metric: 'pressure', readings: 9, unusual: 0 },
    { metric: 'temperature', readings: 9, unusual: 1 },
  ]);
  expect(screenMetrics(readings, 10)).toEqual([]);
});
