import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from './harness.mjs';

/** A scoped, asset-bound token posts telemetry; replays, summaries and anomaly screening. */
export async function checkTelemetry({ password, id }) {
  const issued = await request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Smoke collector',
      password,
      expiresInDays: 1,
      assetId: id,
      scopes: ['assets:read', 'telemetry:read', 'telemetry:write'],
    },
  });
  assert.equal(issued.response.status, 201);
  const bearer = issued.data.secret;
  assert.equal((await request('/assets', { bearer })).data.total, 1);
  assert.equal(
    (
      await request('/assets', {
        bearer,
        method: 'POST',
        body: { name: 'Denied', equipmentType: 'Motor' },
      })
    ).response.status,
    403
  );
  const rule = await request('/alert-rules', {
    method: 'POST',
    body: {
      assetId: id,
      name: 'Smoke temperature',
      metric: 'temperature',
      operator: 'gt',
      threshold: 40,
    },
  });
  assert.equal(rule.response.status, 201);
  const batch = {
    batchId: randomUUID(),
    samples: [
      { recordedAt: new Date().toISOString(), readings: { temperature: 30 } },
      { recordedAt: new Date().toISOString(), readings: { temperature: 50 } },
    ],
  };
  assert.equal(
    (
      await request(`/assets/${id}/telemetry`, {
        method: 'POST',
        bearer,
        body: batch,
      })
    ).data.replayed,
    false
  );
  assert.equal(
    (
      await request(`/assets/${id}/telemetry`, {
        method: 'POST',
        bearer,
        body: batch,
      })
    ).data.replayed,
    true
  );
  const summary = await request(
    `/assets/${id}/telemetry/summary?metric=temperature`,
    { bearer }
  );
  assert.equal(summary.data.totals.count, 2);
  assert.equal(summary.data.totals.average, 40);
  const screening = await request(
    `/assets/${id}/telemetry/anomalies?metric=temperature`,
    { bearer }
  );
  assert.equal(screening.data.sampleCount, 2);
  assert.equal(screening.data.baseline.method, 'insufficient');
  return { issued, bearer, batch };
}
