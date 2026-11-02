import assert from 'node:assert/strict';
import { request, session } from './harness.mjs';

/** Work requests and triage, crafts, technicians and work assignment. */
export async function checkWorkRequests({ id, ownerCookie, memberCookie }) {
  // A viewer reports a problem; once a planner, the same member accepts it into work.
  const memberId = (await request('/account/team')).data.members[0].userId;
  const setRole = (role) =>
    request(`/account/team/members/${memberId}`, {
      method: 'PATCH',
      body: { role },
    });
  assert.equal((await setRole('viewer')).response.status, 200);
  session.cookie = memberCookie;
  const reported = await request('/work-requests', {
    method: 'POST',
    body: { assetId: id, title: 'Smoke motor overheating', urgency: 'urgent' },
  });
  assert.equal(reported.response.status, 201);
  assert.equal(reported.data.requestedByName, 'Team member fixture');
  const repeated = await request('/work-requests', {
    method: 'POST',
    body: { assetId: id, title: 'smoke motor overheating!' },
  });
  assert.equal(repeated.error.code, 'DUPLICATE_REQUEST');
  assert.equal(repeated.error.existingId, reported.data.id);
  const accept = () =>
    request(`/work-requests/${reported.data.id}/accept`, {
      method: 'POST',
      body: { version: reported.data.version },
    });
  assert.equal((await accept()).error.code, 'ROLE_FORBIDDEN');
  session.cookie = ownerCookie;
  assert.equal((await setRole('planner')).response.status, 200);
  session.cookie = memberCookie;
  const accepted = await accept();
  assert.equal(accepted.response.status, 201);
  assert.equal(accepted.data.workRequest.status, 'accepted');
  const linked = await request(`/work-orders/${accepted.data.workOrder.id}`);
  assert.equal(linked.data.workRequestId, reported.data.id);
  assert.equal(linked.data.priority, 'high');
  // The planner adds a craft and themselves as a technician, assigns the accepted
  // order and finds it in their own queue; the owner, who is no technician, has none.
  assert.equal(
    (await request('/crafts', { method: 'POST', body: { name: 'Electrical' } }))
      .response.status,
    201
  );
  const crew = await request('/technicians', {
    method: 'POST',
    body: { memberId, crafts: ['electrical'], weeklyHours: 32 },
  });
  assert.equal(crew.response.status, 201);
  assert.equal(crew.data.name, 'Team member fixture');
  const unknownCraft = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Weld bracket', craft: 'Welding', assigneeId: crew.data.id },
  });
  assert.equal(unknownCraft.error.code, 'UNKNOWN_CRAFT');
  const assigned = await request(`/work-orders/${linked.data.id}`, {
    method: 'PATCH',
    body: {
      assigneeId: crew.data.id,
      craft: 'Electrical',
      estimatedHours: 1.5,
      version: linked.data.version,
    },
  });
  assert.equal(assigned.response.status, 200);
  assert.equal(assigned.data.assigneeName, 'Team member fixture');
  const queue = await request('/my-work');
  assert.equal(queue.data.technician.id, crew.data.id);
  assert.deepEqual(
    queue.data.items.map((item) => item.id),
    [linked.data.id]
  );
  assert.equal(queue.data.technician.openEstimatedHours, 1.5);
  return { linked };
}
