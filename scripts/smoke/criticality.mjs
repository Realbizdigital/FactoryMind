import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Asset criticality, default priorities and the risk matrix. */
export async function checkCriticality({ smokePress }) {
  // Asset criticality: the member planner assesses the press as class A, and new work
  // on it without a priority opens at high.
  const assessedPress = await request(
    `/assets/${smokePress.data.id}/criticality`,
    {
      method: 'PATCH',
      body: {
        safety: 5,
        environment: 2,
        production: 4,
        cost: 3,
        likelihood: 3,
        note: 'Crush hazard at the die',
        version: 0,
      },
    }
  );
  assert.equal(assessedPress.data.riskScore, 15);
  assert.equal(assessedPress.data.riskClass, 'A');
  const guardCheck = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke guard check', assetId: smokePress.data.id },
  });
  assert.equal(guardCheck.data.priority, 'high');
  assert.equal(guardCheck.data.assetRiskClass, 'A');
  const classA = await request('/assets?riskClass=A');
  assert.deepEqual(
    classA.data.items.map((item) => item.id),
    [smokePress.data.id]
  );
  const riskMatrix = (await request('/reports/criticality')).data;
  assert.equal(
    riskMatrix.matrix.find(
      (cell) => cell.likelihood === 3 && cell.consequence === 5
    ).assets,
    1
  );
  assert.equal(riskMatrix.classes[0].items[0].assetId, smokePress.data.id);
}
