import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Planned work from schedules, capacity planning and schedule levelling. */
export async function checkPlanning({ linked }) {
  // A schedule's craft and estimate reach the order it opens, and levelling fits that
  // planned work and the assigned order into the member's 32 hours this week.
  const panelCheck = await request('/maintenance-schedules', {
    method: 'POST',
    body: {
      title: 'Smoke panel check',
      intervalDays: 30,
      firstDueAt: new Date().toISOString(),
      craft: 'Electrical',
      estimatedHours: 2,
    },
  });
  assert.equal(panelCheck.data.craft, 'Electrical');
  const generated = (
    await request('/maintenance-schedules/run', { method: 'POST' })
  ).data.generated.find((item) => item.scheduleId === panelCheck.data.id);
  assert.equal(
    (await request(`/work-orders/${generated.workOrderId}`)).data
      .estimatedHours,
    2
  );
  const before = await request('/planning/capacity?weeks=2');
  const electrical = (report) =>
    report.crafts.find((row) => row.craft === 'Electrical');
  assert.equal(electrical(before.data).load[0].availableHours, 32);
  assert.ok(before.data.backlog.estimatedHours >= 3.5);
  const level = (body) =>
    request('/planning/schedule/level', { method: 'POST', body });
  const proposal = await level({ weeks: 2 });
  assert.equal(proposal.data.applied, false);
  assert.deepEqual(
    proposal.data.changes
      .map((change) => change.workOrderId)
      .filter((workOrderId) =>
        [linked.data.id, generated.workOrderId].includes(workOrderId)
      )
      .sort(),
    [linked.data.id, generated.workOrderId].sort()
  );
  const applied = await level({
    weeks: 2,
    apply: true,
    planId: proposal.data.planId,
  });
  assert.equal(applied.data.applied, true);
  assert.equal(
    (await request(`/work-orders/${linked.data.id}`)).data.scheduledWeek,
    applied.data.weeks[0]
  );
  assert.equal(
    electrical((await request('/planning/capacity?weeks=2')).data).load[0]
      .plannedHours,
    3.5
  );
  // Once applied, the same proposal no longer matches the schedule.
  assert.equal(
    (await level({ weeks: 2, apply: true, planId: proposal.data.planId })).error
      .code,
    'VERSION_CONFLICT'
  );
}
