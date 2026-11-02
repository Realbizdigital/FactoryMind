import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Service-level targets and compliance. */
export async function checkServiceLevels({ kpi }) {
  // The planner sets critical targets; a critical repair runs a 15-minute response clock,
  // starting it meets the target and the compliance report counts it.
  const setCritical = (body) =>
    request('/sla/targets/critical', { method: 'PATCH', body });
  assert.equal(
    (await setCritical({ responseHours: 0.25, resolutionHours: 4, version: 0 }))
      .data.version,
    1
  );
  assert.equal(
    (await setCritical({ responseHours: 1, version: 0 })).error.code,
    'VERSION_CONFLICT'
  );
  const breakdown = await request('/work-orders', {
    method: 'POST',
    body: {
      title: 'Smoke SLA breakdown',
      priority: 'critical',
      maintenanceType: 'corrective',
    },
  });
  assert.equal(breakdown.data.sla.response.state, 'on_track');
  assert.equal(
    Date.parse(breakdown.data.sla.response.dueAt) -
      Date.parse(breakdown.data.createdAt),
    900000
  );
  const responded = await request(`/work-orders/${breakdown.data.id}`, {
    method: 'PATCH',
    body: { status: 'in_progress', version: breakdown.data.version },
  });
  assert.equal(responded.data.sla.response.state, 'met');
  assert.equal(responded.data.sla.resolution.state, 'on_track');
  const compliance = (await request('/reports/sla')).data.byPriority[0];
  assert.equal(compliance.priority, 'critical');
  assert.equal(compliance.response.met, 1);
  assert.equal(compliance.response.compliancePercent, 100);
  assert.equal(compliance.resolution.running, 1);
  // The scorecard times the same response by its first start against the target.
  const responseTime = kpi(
    (await request('/reports/scorecard')).data,
    'responseTime'
  );
  assert.equal(responseTime.status, 'on-target');
  assert.equal(
    responseTime.facts.find((fact) => fact.key === 'withinTargetPercent')
      .current,
    100
  );
}
