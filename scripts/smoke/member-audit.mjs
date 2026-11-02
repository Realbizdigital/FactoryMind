import assert from 'node:assert/strict';
import { request, session } from './harness.mjs';

/** What a member planner sees of the audit trail. */
export async function checkMemberAudit({
  ownerCookie,
  linked,
  smokePress,
  permit,
}) {
  // The planner's stream withholds the owner's sign-ins and tokens and has no hashes.
  const memberStream = await request('/audit/stream?limit=1000');
  assert.equal(memberStream.response.status, 200);
  assert.ok(memberStream.data.items.some((item) => item.gap === 'withheld'));
  assert.ok(
    memberStream.data.items.every(
      (item) => item.hash === null && !/^(session|api_token)\./.test(item.event)
    )
  );
  session.cookie = ownerCookie;
  assert.equal((await request('/my-work')).data.technician, null);
  const recent = (await request('/audit?limit=80')).data.items;
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'work_order.assigned' &&
        item.resourceId === linked.data.id &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'work_schedule.levelled' &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'sla_target.updated' &&
        item.metadata.priority === 'critical' &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'permit.issued' &&
        item.resourceId === permit.id &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'asset_criticality.assessed' &&
        item.resourceId === smokePress.data.id &&
        item.metadata.riskClass === 'A' &&
        item.actorName === 'Team member fixture'
    )
  );
}
