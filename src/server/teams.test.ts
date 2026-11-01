// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { roleScopes } from './teams';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const PASSWORD = 'Test-only-password-2026';
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const as =
  (cookie: string) =>
  (
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
  ) =>
    fixture.request(path, {
      method,
      cookie,
      ...(body === undefined ? {} : { body }),
    });
const alice = () => as(fixture.alice.cookie);
const bob = () => as(fixture.bob.cookie);
async function errorCode(response: Promise<Response>) {
  return (await (await response).json()).error?.code;
}
/** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
async function join(role: string) {
  const invite = await data(
    alice()('/account/team/invitations', { role, expiresInDays: 3 })
  );
  await data(bob()('/account/memberships/accept', { code: invite.code }));
  await data(
    bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
  );
  return invite;
}

describe('invitations', () => {
  it('lets an invited account join once, with the invited role', async () => {
    const created = await data(
      alice()('/account/team/invitations', { role: 'technician' })
    );
    expect(created.code).toMatch(/^fmi_[\w-]{32}$/);
    expect(created.invitation).toMatchObject({
      role: 'technician',
      createdBy: 'alice',
      expiresAt: new Date(fixture.now() + 7 * 86400000).toISOString(),
    });
    const team = await data(alice()('/account/team'));
    expect(JSON.stringify(team)).not.toContain(created.code);
    expect(team.invitations).toHaveLength(1);
    // The owner cannot join their own workspace.
    expect(
      await errorCode(
        alice()('/account/memberships/accept', { code: created.code })
      )
    ).toBe('ALREADY_MEMBER');
    const joined = await data(
      bob()('/account/memberships/accept', { code: created.code })
    );
    expect(joined).toMatchObject({
      workspaceId: fixture.alice.id,
      ownerName: 'alice',
      role: 'technician',
    });
    expect(
      await errorCode(
        bob()('/account/memberships/accept', { code: created.code })
      )
    ).toBe('INVITATION_INVALID');
    const memberships = await data(bob()('/account/memberships'));
    expect(
      memberships.items.map((item: { role: string }) => item.role)
    ).toEqual(['owner', 'technician']);
    expect((await data(alice()('/account/team'))).members).toMatchObject([
      { userId: fixture.bob.id, role: 'technician', mfaEnabled: false },
    ]);
    // Expired and revoked codes are refused alike.
    const later = await data(
      alice()('/account/team/invitations', { role: 'viewer', expiresInDays: 1 })
    );
    const revoked = await data(
      alice()('/account/team/invitations', { role: 'viewer' })
    );
    await data(
      alice()(
        '/account/team/invitations/' + revoked.invitation.id,
        undefined,
        'DELETE'
      )
    );
    fixture.advance(86400000 + 1);
    const carol = await fixture.seed('carol@example.test');
    for (const code of [later.code, revoked.code])
      expect(
        await errorCode(
          as(carol.cookie)('/account/memberships/accept', { code })
        )
      ).toBe('INVITATION_INVALID');
    expect(
      (
        await as(carol.cookie)('/account/memberships/accept', {
          code: 'fmi_' + 'x'.repeat(31),
        })
      ).status
    ).toBe(400);
  });
});

describe('acting in a shared workspace', () => {
  it('reads and writes the owner records within the role and attributes changes', async () => {
    const asset = await data(
      alice()('/assets', { name: 'Press 4', equipmentType: 'Press' })
    );
    await join('technician');
    const me = await data(bob()('/auth/me'));
    expect(me.user.id).toBe(fixture.bob.id);
    expect(me.workspace).toEqual({
      ownerId: fixture.alice.id,
      ownerName: 'alice',
      role: 'technician',
    });
    expect((await data(bob()('/assets'))).items[0].id).toBe(asset.id);
    const order = await data(
      bob()('/work-orders', { title: 'Replace seal', assetId: asset.id })
    );
    expect((await data(alice()('/work-orders/' + order.id))).title).toBe(
      'Replace seal'
    );
    // Bob's own workspace is untouched.
    const own = await data(
      bob()('/account/memberships/active', { workspaceId: fixture.bob.id })
    );
    expect(own.role).toBe('owner');
    expect((await data(bob()('/work-orders'))).total).toBe(0);
    await data(
      bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
    const entry = (await data(alice()('/audit?limit=5'))).items.find(
      (item: { event: string }) => item.event === 'work_order.created'
    );
    expect(entry).toMatchObject({
      actorId: fixture.bob.id,
      actorName: 'bob',
    });
    const ownerEntry = (await data(alice()('/audit?limit=20'))).items.find(
      (item: { event: string }) => item.event === 'asset.created'
    );
    expect(ownerEntry.actorId).toBeNull();
    // Outside the technician role.
    for (const [path, body, method] of [
      ['/assets', { name: 'X', equipmentType: 'Y' }, 'POST'],
      ['/audit', undefined, 'GET'],
      ['/account/export', undefined, 'GET'],
      ['/account/webhooks', undefined, 'GET'],
      ['/account/team', undefined, 'GET'],
      ['/account/team', { requireMfa: true }, 'PATCH'],
    ] as const)
      expect(await errorCode(bob()(path, body, method)), path).toBe(
        'ROLE_FORBIDDEN'
      );
    // The snapshot works but leaves out the audit log for this role.
    const snapshot = await data(bob()('/account/workspace'));
    expect(snapshot.workspace).toEqual({
      ownerId: fixture.alice.id,
      ownerName: 'alice',
      role: 'technician',
    });
    expect(snapshot.audit.items).toEqual([]);
    expect(snapshot.assets.items[0].id).toBe(asset.id);
    // Personal operations stay on Bob's own account.
    expect((await data(bob()('/auth/tokens'))).items).toEqual([]);
    expect((await data(bob()('/auth/mfa'))).enabled).toBe(false);
  });

  it('gives viewers read access and lets them report problems only', async () => {
    await join('viewer');
    expect((await bob()('/work-orders')).status).toBe(200);
    expect(
      await errorCode(bob()('/work-orders', { title: 'Not allowed' }))
    ).toBe('ROLE_FORBIDDEN');
    expect(
      (await bob()('/work-requests', { title: 'Guard loose' })).status
    ).toBe(201);
    expect(
      await errorCode(
        bob()('/planning/capacity', {
          hoursPerShift: 8,
          shiftsPerDay: 2,
          daysPerWeek: 5,
          cycleTimeSeconds: 30,
          availabilityPercent: 90,
          performancePercent: 90,
          qualityPercent: 98,
          weeklyDemand: 1000,
        })
      )
    ).not.toBe('ROLE_FORBIDDEN');
  });
});

describe('team management', () => {
  it('lets admins manage members below admin and the owner manage everyone', async () => {
    await join('admin');
    const carol = await fixture.seed('carol@example.test');
    // Bob acts as an admin in Alice's workspace.
    const invite = await data(
      bob()('/account/team/invitations', { role: 'planner' })
    );
    expect(invite.invitation.createdBy).toBe('bob');
    expect(
      await errorCode(bob()('/account/team/invitations', { role: 'admin' }))
    ).toBe('ROLE_FORBIDDEN');
    await data(
      as(carol.cookie)('/account/memberships/accept', { code: invite.code })
    );
    const promoted = await data(
      bob()(
        '/account/team/members/' + carol.id,
        { role: 'technician' },
        'PATCH'
      )
    );
    expect(promoted.role).toBe('technician');
    expect(
      await errorCode(
        bob()('/account/team/members/' + carol.id, { role: 'admin' }, 'PATCH')
      )
    ).toBe('ROLE_FORBIDDEN');
    // Bob cannot demote himself or another admin; the owner can.
    expect(
      await errorCode(
        bob()('/account/team/members/' + fixture.bob.id, undefined, 'DELETE')
      )
    ).toBe('ROLE_FORBIDDEN');
    expect(
      await errorCode(bob()('/account/team', { requireMfa: true }, 'PATCH'))
    ).toBe('ROLE_FORBIDDEN');
    await data(bob()('/account/team/members/' + carol.id, undefined, 'DELETE'));
    const events = (await data(alice()('/audit?limit=20'))).items.map(
      (item: { event: string; actorName: string | null }) =>
        `${item.event}:${item.actorName ?? 'owner'}`
    );
    expect(events).toEqual(
      expect.arrayContaining([
        'team.member_joined:bob',
        'team.invitation_created:bob',
        'team.member_joined:carol',
        'team.member_role_changed:bob',
        'team.member_removed:bob',
      ])
    );
    // Removal takes effect on the member's next request.
    await data(
      alice()('/account/team/members/' + fixture.bob.id, undefined, 'DELETE')
    );
    expect(await errorCode(bob()('/assets'))).toBe('WORKSPACE_ACCESS_REVOKED');
    expect((await data(bob()('/assets'))).total).toBe(0);
  });

  it('voids invitations made by an admin who is removed or demoted', async () => {
    await join('admin');
    const before = await data(
      bob()('/account/team/invitations', { role: 'planner', expiresInDays: 14 })
    );
    const kept = await data(
      bob()('/account/team/invitations', { role: 'viewer', expiresInDays: 14 })
    );
    // Demotion revokes Bob's pending codes; the owner's own codes are unaffected.
    const owners = await data(
      alice()('/account/team/invitations', { role: 'viewer' })
    );
    await data(
      alice()(
        '/account/team/members/' + fixture.bob.id,
        { role: 'viewer' },
        'PATCH'
      )
    );
    const team = await data(alice()('/account/team'));
    expect(team.invitations.map((item: { id: string }) => item.id)).toEqual([
      owners.invitation.id,
    ]);
    await data(
      bob()('/account/memberships/' + fixture.alice.id, undefined, 'DELETE')
    );
    for (const code of [before.code, kept.code])
      expect(
        await errorCode(bob()('/account/memberships/accept', { code }))
      ).toBe('INVITATION_INVALID');
    // Even a code that escaped revocation fails once its creator lost admin rights.
    fixture.db
      .prepare('UPDATE workspace_invitations SET revoked_at = NULL')
      .run();
    expect(
      await errorCode(
        bob()('/account/memberships/accept', { code: before.code })
      )
    ).toBe('INVITATION_INVALID');
    // Removal revokes too.
    const carol = await fixture.seed('carol@example.test');
    const invite = await data(
      alice()('/account/team/invitations', { role: 'admin' })
    );
    await data(
      as(carol.cookie)('/account/memberships/accept', { code: invite.code })
    );
    await data(
      as(carol.cookie)('/account/memberships/active', {
        workspaceId: fixture.alice.id,
      })
    );
    const carolsCode = await data(
      as(carol.cookie)('/account/team/invitations', { role: 'planner' })
    );
    await data(
      alice()('/account/team/members/' + carol.id, undefined, 'DELETE')
    );
    expect(
      Number(
        fixture.db
          .prepare(
            'SELECT count(*) AS total FROM workspace_invitations WHERE id = ? AND revoked_at IS NOT NULL'
          )
          .get(carolsCode.invitation.id)!.total
      )
    ).toBe(1);
  });

  it("hides the owner's own sign-in and credential events from members", async () => {
    await join('planner');
    await data(alice()('/assets', { name: 'Kiln', equipmentType: 'Kiln' }));
    fixture.db
      .prepare(
        "INSERT INTO audit_events (id, user_id, event, resource_id, metadata_json, created_at) VALUES (?, ?, 'session.created', NULL, '{}', ?), (?, ?, 'mfa.enabled', NULL, '{}', ?)"
      )
      .run(
        crypto.randomUUID(),
        fixture.alice.id,
        new Date(fixture.now()).toISOString(),
        crypto.randomUUID(),
        fixture.alice.id,
        new Date(fixture.now()).toISOString()
      );
    const events = (log: { items: { event: string }[] }) =>
      log.items.map((item) => item.event);
    const member = await data(bob()('/audit?limit=100'));
    expect(events(member)).toContain('asset.created');
    expect(events(member)).not.toContain('session.created');
    expect(events(member)).not.toContain('mfa.enabled');
    expect(member.total).toBe(member.items.length);
    const snapshot = await data(bob()('/account/workspace'));
    expect(events(snapshot.audit)).not.toContain('session.created');
    const owner = await data(alice()('/audit?limit=100'));
    expect(events(owner)).toEqual(
      expect.arrayContaining(['session.created', 'mfa.enabled'])
    );
  });

  it('can require members to use two-factor authentication', async () => {
    await join('planner');
    const settings = await data(
      alice()('/account/team', { requireMfa: true }, 'PATCH')
    );
    expect(settings.requireMfa).toBe(true);
    expect(await errorCode(bob()('/assets'))).toBe('MFA_ENROLLMENT_REQUIRED');
    // Enrolment itself stays reachable.
    expect(
      (await bob()('/auth/mfa/setup', { password: PASSWORD })).status
    ).toBe(200);
  });

  it('lets members leave and keeps workspace lists private', async () => {
    await join('viewer');
    expect(
      (await fixture.request('/account/team', { cookie: fixture.bob.cookie }))
        .status
    ).toBe(403);
    await data(
      bob()('/account/memberships/' + fixture.alice.id, undefined, 'DELETE')
    );
    expect((await data(bob()('/account/memberships'))).items).toHaveLength(1);
    const left = (await data(alice()('/audit?limit=10'))).items.find(
      (item: { event: string }) => item.event === 'team.member_left'
    );
    expect(left).toMatchObject({ actorName: 'bob' });
    expect(
      (
        await bob()('/account/memberships/active', {
          workspaceId: fixture.alice.id,
        })
      ).status
    ).toBe(404);
  });

  it('keeps API tokens on their own account', async () => {
    await join('admin');
    const minted = await data(
      fixture.request('/auth/tokens', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: {
          name: 'Bob reader',
          password: PASSWORD,
          scopes: ['assets:read'],
          expiresInDays: 1,
        },
      })
    );
    await data(
      alice()('/assets', { name: 'Alice only', equipmentType: 'Pump' })
    );
    const listed = await data(
      fixture.request('/assets', {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + minted.secret },
      })
    );
    expect(listed.total).toBe(0);
  });

  it('defines strictly growing role permissions', () => {
    const order = ['viewer', 'technician', 'planner', 'admin'] as const;
    for (let index = 1; index < order.length; index += 1)
      for (const scope of roleScopes[order[index - 1]])
        expect(roleScopes[order[index]]).toContain(scope);
    // Viewers write nothing but problem reports, which only enter the triage queue.
    expect(
      roleScopes.viewer.filter((scope) => scope.endsWith(':write'))
    ).toEqual(['requests:write']);
  });
});
