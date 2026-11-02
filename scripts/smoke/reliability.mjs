import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Usage-based maintenance, failure Pareto, Weibull, reliability growth and asset health. */
export async function checkReliability({ id, bearer }) {
  // A run-hour counter crossing its service point opens a work order at ingestion.
  const meter = await request('/meter-plans', {
    method: 'POST',
    body: {
      assetId: id,
      title: 'Service after 100 run hours',
      metric: 'run_hours',
      interval: 100,
      nextDue: 100,
    },
  });
  assert.equal(meter.response.status, 201);
  await request(`/assets/${id}/telemetry`, {
    method: 'POST',
    body: {
      samples: [
        { recordedAt: new Date().toISOString(), readings: { run_hours: 101 } },
      ],
    },
  });
  const serviced = (await request('/work-orders?limit=100')).data.items.filter(
    (order) => order.meterPlanId === meter.data.id
  );
  assert.equal(serviced.length, 1);
  assert.equal(serviced[0].meterDue, 100);
  const pareto = await request('/reliability/pareto');
  assert.equal(pareto.response.status, 200);
  // Two failures are too few for a Weibull fit, however close together they fall.
  const pump = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke pump', equipmentType: 'Smoke pump' },
  });
  for (let index = 0; index < 2; index += 1) {
    const failure = await request('/work-orders', {
      method: 'POST',
      body: {
        title: 'Smoke pump failure',
        assetId: pump.data.id,
        maintenanceType: 'corrective',
      },
    });
    for (const [status, version] of [
      ['in_progress', 1],
      ['completed', 2],
    ])
      await request(`/work-orders/${failure.data.id}`, {
        method: 'PATCH',
        body: { status, version },
      });
  }
  const life = await request(
    `/reliability/weibull?assetId=${pump.data.id}&preventiveCost=100&correctiveCost=1000`
  );
  assert.equal(life.response.status, 200);
  assert.equal(life.data.status, 'insufficient-data');
  assert.equal(life.data.data.failures + life.data.data.excluded, 2);
  assert.equal(life.data.headline, null);
  assert.equal(life.data.interval, null);
  // Reliability growth counts the same failures, and pools the whole workspace by default.
  const growth = await request(
    `/reliability/growth?assetId=${pump.data.id}&confidence=0.95&horizonDays=7`
  );
  assert.equal(growth.response.status, 200);
  assert.equal(growth.data.data.failures, life.data.data.failures);
  assert.equal(growth.data.data.excluded, life.data.data.excluded);
  assert.equal(growth.data.status, 'insufficient-data');
  assert.equal(growth.data.fit, null);
  const fleet = await request('/reliability/growth');
  assert.equal(fleet.response.status, 200);
  assert.equal(fleet.data.scope.equipmentType, null);
  assert.ok(fleet.data.scope.assets >= 2);
  assert.ok(fleet.data.data.failures >= growth.data.data.failures);
  const ambiguous = await request(
    `/reliability/growth?assetId=${pump.data.id}&equipmentType=Smoke%20pump`
  );
  assert.equal(ambiguous.response.status, 400);
  assert.equal(ambiguous.error.code, 'VALIDATION_ERROR');
  // The same two failures, reported moments ago, empty the pump's failure component.
  const pumpHealth = await request(`/assets/${pump.data.id}/health`);
  assert.equal(pumpHealth.response.status, 200);
  assert.equal(pumpHealth.data.components.length, 6);
  const failures = pumpHealth.data.components.find(
    (component) => component.key === 'failures'
  );
  assert.equal(failures.value, 0);
  assert.match(failures.driver, /^2 failures in the last 365 days/);
  assert.equal(pumpHealth.data.trend, null);
  const ranking = await request('/assets/health?limit=100');
  assert.ok(ranking.data.items.some((item) => item.asset.id === pump.data.id));
  const scores = ranking.data.items.map((item) => item.score);
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => a - b)
  );
  // The collector's token reads no alerts or work orders, so not through a score either.
  const unscoped = await request(`/assets/${id}/health`, { bearer });
  assert.equal(unscoped.response.status, 403);
  assert.equal(unscoped.error.code, 'INSUFFICIENT_SCOPE');
}
