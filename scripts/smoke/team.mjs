import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { invitation, request, session } from './harness.mjs';

/** Team roles and attribution, and the security posture. */
export async function checkTeam({ password, signedIn }) {
  // A technician invited into the owner's workspace can work orders but not assets.
  const ownerCookie = session.cookie;
  const invite = await request('/account/team/invitations', {
    method: 'POST',
    body: { role: 'technician' },
  });
  assert.equal(invite.response.status, 201);
  const memberEmail = `smoke-member-${randomUUID()}@example.test`;
  await request('/auth/register', {
    method: 'POST',
    body: {
      email: memberEmail,
      name: 'Team member fixture',
      password,
      registrationToken: invitation,
    },
  });
  await request('/auth/login', {
    method: 'POST',
    body: { email: memberEmail, password },
  });
  await request('/account/memberships/accept', {
    method: 'POST',
    body: { code: invite.data.code },
  });
  await request('/account/memberships/active', {
    method: 'POST',
    body: { workspaceId: signedIn.data.user.id },
  });
  assert.ok((await request('/assets')).data.total >= 1);
  const denied = await request('/assets', {
    method: 'POST',
    body: { name: 'Not allowed', equipmentType: 'Motor' },
  });
  assert.equal(denied.error.code, 'ROLE_FORBIDDEN');
  const memberOrder = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Member inspection' },
  });
  assert.equal(memberOrder.response.status, 201);
  const memberCookie = session.cookie;
  session.cookie = ownerCookie;
  const attributed = await request('/audit?limit=5');
  assert.ok(
    attributed.data.items.some(
      (item) =>
        item.event === 'work_order.created' &&
        item.actorName === 'Team member fixture'
    )
  );
  // The owner sees what to fix in the shared workspace; a technician may not look.
  const posture = await request('/account/security-posture');
  assert.equal(posture.response.status, 200);
  assert.ok(posture.data.score >= 0 && posture.data.score <= 100);
  const raised = posture.data.findings.map((finding) => finding.id);
  assert.ok(raised.includes('owner-mfa-off'));
  assert.ok(raised.includes('team-mfa-optional'));
  assert.ok(!JSON.stringify(posture.data).includes('whsec_'));
  session.cookie = memberCookie;
  assert.equal(
    (await request('/account/security-posture')).error.code,
    'ROLE_FORBIDDEN'
  );
  session.cookie = ownerCookie;
  return { ownerCookie, memberCookie };
}
