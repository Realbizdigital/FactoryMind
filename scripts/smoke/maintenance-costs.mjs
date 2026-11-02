import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Parts issued and labour booked to a repair, maintenance cost and the scorecard. */
export async function checkMaintenanceCosts({ id, production }) {
  const part = await request('/parts', {
    method: 'POST',
    body: {
      sku: 'SMOKE-1',
      name: 'Smoke bearing',
      unitCost: 10,
      initialQuantity: 4,
      reorderPoint: 5,
    },
  });
  assert.equal(part.response.status, 201);
  assert.equal(part.data.belowReorderPoint, true);
  const receipt = await request(`/parts/${part.data.id}/transactions`, {
    method: 'POST',
    body: { kind: 'receive', quantity: 4, unitCost: 14 },
  });
  assert.equal(receipt.data.part.unitCost, 12);
  const job = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke repair', assetId: id, maintenanceType: 'corrective' },
  });
  const booked = await request(`/work-orders/${job.data.id}/parts`, {
    method: 'POST',
    body: { partId: part.data.id, quantity: 2 },
  });
  assert.equal(booked.data.totals.partsCost, 24);
  const logged = await request(`/work-orders/${job.data.id}/labor`, {
    method: 'POST',
    body: { technician: 'Smoke', hours: 1.5, hourlyRate: 40 },
  });
  assert.equal(logged.data.totals.totalCost, 84);
  assert.equal((await request('/maintenance-costs')).data.totals.totalCost, 84);
  // The scorecard reads the same records back: this month's cost and reactive repair,
  // and OEE for the month the run started in, which may be the previous one.
  const scorecard = await request('/reports/scorecard');
  assert.equal(scorecard.response.status, 200);
  const kpi = (card, key) => card.metrics.find((item) => item.key === key);
  assert.equal(scorecard.data.metrics.length, 14);
  assert.equal(kpi(scorecard.data, 'maintenanceCost').value, 84);
  assert.equal(kpi(scorecard.data, 'reactiveWork').value, 100);
  const runMonth = await request(
    '/reports/scorecard?' +
      new URLSearchParams({ at: production.data.startedAt })
  );
  assert.equal(kpi(runMonth.data, 'oee').value, 69.27);
  return { job, kpi };
}
