// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fixture, setupTechnicianFixture } from './technicians.fixtures';

setupTechnicianFixture();

describe('crafts and technicians API', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  async function refused(
    response: Response | Promise<Response>,
    status: number,
    errorCode?: string
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    if (errorCode) expect((await value.json()).error.code).toBe(errorCode);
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
  const owner = () => as(fixture.alice.cookie);
  const bob = () => as(fixture.bob.cookie);
  const withToken =
    (secret: string) =>
    (
      path: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST'
    ) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        ...(body === undefined ? {} : { body }),
        headers: { Authorization: 'Bearer ' + secret },
      });
  async function token(scopes: string[]) {
    const minted = await data(
      owner()('/auth/tokens', {
        name: scopes.join(' '),
        password: PASSWORD,
        scopes,
        expiresInDays: 1,
      })
    );
    return withToken(minted.secret as string);
  }
  /** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
  async function invite(role: string) {
    const invitation = await data(
      owner()('/account/team/invitations', { role, expiresInDays: 3 })
    );
    await data(bob()('/account/memberships/accept', { code: invitation.code }));
    await data(
      bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
  }

  it('lets planners configure crafts and technicians that every role reads', async () => {
    await invite('planner');
    const mechanical = await data(bob()('/crafts', { name: 'Mechanical' }));
    expect(mechanical).toMatchObject({ name: 'Mechanical', version: 1 });
    const renamed = await data(
      bob()(
        '/crafts/' + mechanical.id,
        { name: 'Mechanical fitting', version: 1 },
        'PATCH'
      )
    );
    expect(renamed.name).toBe('Mechanical fitting');
    const own = await data(
      bob()('/technicians', {
        memberId: fixture.bob.id,
        crafts: ['mechanical FITTING'],
        weeklyHours: 30,
      })
    );
    expect(own).toMatchObject({
      kind: 'member',
      memberId: fixture.bob.id,
      name: 'bob',
      crafts: ['Mechanical fitting'],
      weeklyHours: 30,
    });
    const contractor = await data(
      bob()('/technicians', { name: 'Hydra Services' })
    );
    expect(contractor.weeklyHours).toBe(40);
    expect(
      await data(
        bob()(
          '/technicians/' + contractor.id,
          { weeklyHours: 12, version: 1 },
          'PATCH'
        )
      )
    ).toMatchObject({ weeklyHours: 12, version: 2 });
    expect(await data(owner()('/technicians/' + own.id))).toEqual(own);
    expect(
      (await data(owner()('/technicians?craft=Mechanical%20fitting'))).items
    ).toEqual([own]);
    expect((await data(owner()('/crafts'))).items).toEqual([
      { ...renamed, technicians: 1 },
    ]);
    const actors = fixture.db
      .prepare(
        "SELECT event, actor_id FROM audit_events WHERE user_id = ? AND (event LIKE 'craft.%' OR event LIKE 'technician.%') ORDER BY seq"
      )
      .all(fixture.alice.id)
      .map((row) => [row.event, row.actor_id]);
    expect(actors).toEqual([
      ['craft.created', fixture.bob.id],
      ['craft.updated', fixture.bob.id],
      ['technician.created', fixture.bob.id],
      ['technician.created', fixture.bob.id],
      ['technician.updated', fixture.bob.id],
    ]);
  });

  it('keeps configuration from technicians and viewers, who still read it', async () => {
    const mechanical = await data(owner()('/crafts', { name: 'Mechanical' }));
    const hydra = await data(owner()('/technicians', { name: 'Hydra' }));
    for (const role of ['technician', 'viewer']) {
      if (role === 'technician') await invite(role);
      else
        await data(
          owner()('/account/team/members/' + fixture.bob.id, { role }, 'PATCH')
        );
      expect((await data(bob()('/crafts'))).items).toHaveLength(1);
      expect((await data(bob()('/technicians'))).total).toBe(1);
      expect((await data(bob()('/technicians/' + hydra.id))).name).toBe(
        'Hydra'
      );
      await refused(
        bob()('/crafts', { name: 'Welding' }),
        403,
        'ROLE_FORBIDDEN'
      );
      await refused(
        bob()(
          '/crafts/' + mechanical.id,
          { active: false, version: 1 },
          'PATCH'
        ),
        403,
        'ROLE_FORBIDDEN'
      );
      await refused(
        bob()('/technicians', { memberId: fixture.bob.id }),
        403,
        'ROLE_FORBIDDEN'
      );
      await refused(
        bob()(
          '/technicians/' + hydra.id,
          { weeklyHours: 1, version: 1 },
          'PATCH'
        ),
        403,
        'ROLE_FORBIDDEN'
      );
    }
  });

  it('requires work-orders:read to read and assets:write to change', async () => {
    const reader = await token(['work-orders:read']);
    const writer = await token(['assets:write']);
    const created = await data(writer('/crafts', { name: 'Electrical' }));
    const technician = await data(
      writer('/technicians', { name: 'Volt Ltd', crafts: ['Electrical'] })
    );
    expect((await data(reader('/crafts'))).items[0].id).toBe(created.id);
    expect((await data(reader('/technicians'))).items[0].id).toBe(
      technician.id
    );
    await refused(
      reader('/crafts', { name: 'Welding' }),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(
      reader(
        '/technicians/' + technician.id,
        { active: false, version: 1 },
        'PATCH'
      ),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(writer('/technicians'), 403, 'INSUFFICIENT_SCOPE');
    await refused(
      writer('/technicians/' + technician.id),
      403,
      'INSUFFICIENT_SCOPE'
    );
  });

  it('validates bodies and filters', async () => {
    await data(owner()('/crafts', { name: 'Mechanical' }));
    for (const body of [
      {},
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(61) },
      { name: 'Welding', active: true },
    ])
      await refused(owner()('/crafts', body), 400, 'VALIDATION_ERROR');
    for (const body of [
      {},
      { memberId: fixture.alice.id, name: 'Both' },
      { memberId: 'not-a-user' },
      { name: 'x'.repeat(81) },
      { name: 'Hydra', weeklyHours: 168.5 },
      { name: 'Hydra', weeklyHours: -1 },
      { name: 'Hydra', crafts: ['Mechanical', 'mechanical'] },
      { name: 'Hydra', crafts: Array.from({ length: 21 }, (_, i) => 'C' + i) },
      { name: 'Hydra', active: false },
    ])
      await refused(owner()('/technicians', body), 400, 'VALIDATION_ERROR');
    const hydra = await data(owner()('/technicians', { name: 'Hydra' }));
    for (const body of [
      { version: 1 },
      { weeklyHours: 10 },
      { memberId: fixture.alice.id, version: 1 },
    ])
      await refused(
        owner()('/technicians/' + hydra.id, body, 'PATCH'),
        400,
        'VALIDATION_ERROR'
      );
    await refused(owner()('/crafts/' + hydra.id, { version: 1 }, 'PATCH'), 400);
    await refused(owner()('/technicians?active=yes'), 400);
    await refused(owner()('/technicians?limit=101'), 400);
    await refused(owner()('/technicians/not-an-id'), 400);
  });

  it('keeps crafts and technicians private to the workspace', async () => {
    const craftRecord = await data(owner()('/crafts', { name: 'Mechanical' }));
    const hydra = await data(owner()('/technicians', { name: 'Hydra' }));
    await refused(bob()('/technicians/' + hydra.id), 404);
    await refused(
      bob()('/technicians/' + hydra.id, { active: false, version: 1 }, 'PATCH'),
      404
    );
    await refused(
      bob()(
        '/crafts/' + craftRecord.id,
        { active: false, version: 1 },
        'PATCH'
      ),
      404
    );
    // Linking Alice as Bob's technician would expose her name in his workspace.
    await refused(bob()('/technicians', { memberId: fixture.alice.id }), 404);
    expect((await data(bob()('/technicians'))).total).toBe(0);
    expect((await data(bob()('/crafts'))).items).toEqual([]);
    await refused(
      bob()('/technicians', { name: 'Hydra', crafts: ['Mechanical'] }),
      400,
      'UNKNOWN_CRAFT'
    );
  });

  it('answers stale versions with 409', async () => {
    const craftRecord = await data(owner()('/crafts', { name: 'Mechanical' }));
    const hydra = await data(owner()('/technicians', { name: 'Hydra' }));
    await data(
      owner()(
        '/crafts/' + craftRecord.id,
        { active: false, version: 1 },
        'PATCH'
      )
    );
    await refused(
      owner()(
        '/crafts/' + craftRecord.id,
        { active: true, version: 1 },
        'PATCH'
      ),
      409,
      'VERSION_CONFLICT'
    );
    await data(
      owner()(
        '/technicians/' + hydra.id,
        { weeklyHours: 8, version: 1 },
        'PATCH'
      )
    );
    await refused(
      owner()(
        '/technicians/' + hydra.id,
        { weeklyHours: 9, version: 1 },
        'PATCH'
      ),
      409,
      'VERSION_CONFLICT'
    );
  });
});
