import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Production runs, OEE and energy performance. */
export async function checkProduction({ id, bearer }) {
  const shiftEnd = Date.now() - 60000;
  const production = await request('/production-runs', {
    method: 'POST',
    body: {
      assetId: id,
      startedAt: new Date(shiftEnd - 8 * 3600000).toISOString(),
      endedAt: new Date(shiftEnd).toISOString(),
      plannedMinutes: 480,
      downtimeMinutes: 60,
      downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
      idealCycleSeconds: 30,
      totalCount: 700,
      goodCount: 665,
    },
  });
  assert.equal(production.response.status, 201);
  assert.equal(production.data.oee.oeePercent, 69.27);
  const oee = await request('/oee');
  assert.equal(oee.data.runCount, 1);
  assert.equal(oee.data.downtime[0].reason, 'Changeover');
  // Energy performance: an energy counter read over the last hours has no whole day
  // yet, so there is no baseline model, but its readings and the shift's run are found.
  const metered = await request(`/assets/${id}/telemetry`, {
    method: 'POST',
    bearer,
    body: {
      samples: [3, 2, 1].map((hoursAgo, index) => ({
        recordedAt: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
        readings: { energy_kwh: 1000 + 40 * index },
      })),
    },
  });
  assert.equal(metered.data.accepted, 3);
  const today = new Date().toISOString().slice(0, 10);
  const energy = await request(
    `/energy/performance?assetIds=${id}&metric=energy_kwh&reportingEnd=${today}`
  );
  assert.equal(energy.response.status, 200);
  assert.equal(energy.data.status, 'insufficient-data');
  assert.equal(energy.data.reason, 'too-few-days');
  assert.equal(energy.data.parameters.baseline.days, 56);
  assert.equal(energy.data.daily.length, 84);
  assert.equal(energy.data.data.assets[0].readings, 3);
  assert.equal(energy.data.data.output[0].runs, 1);
  // The collector's token is bound to its asset and holds no production scope.
  assert.equal(
    (
      await request(`/energy/performance?assetIds=${id}&metric=energy_kwh`, {
        bearer,
      })
    ).response.status,
    404
  );
  assert.equal(
    (
      await request(
        `/energy/performance?assetIds=${id}&metric=energy_kwh&reportingEnd=2099-01-01`
      )
    ).error.code,
    'INVALID_DATE_RANGE'
  );
  return { production };
}
