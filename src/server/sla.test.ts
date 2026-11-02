// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { patchSlaTarget } from './operations';
import { slaTargetPatchSchema } from './contracts';
import {
  alice,
  code,
  events,
  fixture,
  HOUR,
  iso,
  setTargets,
  setupSlaFixture,
  targets,
} from './sla.fixtures';

setupSlaFixture();

describe('service-level targets', () => {
  it('lists every priority, most urgent first, with no targets until they are set', () => {
    expect(targets()).toEqual(
      ['critical', 'high', 'medium', 'low'].map((priority) => ({
        priority,
        responseHours: null,
        resolutionHours: null,
        version: 0,
        updatedAt: null,
      }))
    );
  });

  it('sets, changes and clears targets with version checks and audits each change', () => {
    expect(setTargets('critical', 1, 8)).toEqual({
      priority: 'critical',
      responseHours: 1,
      resolutionHours: 8,
      version: 1,
      updatedAt: iso(fixture.now()),
    });
    // A second writer that read the priority before the first save is refused.
    expect(
      code(() =>
        patchSlaTarget(fixture.db, alice(), 'critical', {
          responseHours: 2,
          version: 0,
        })
      )
    ).toBe('VERSION_CONFLICT');
    fixture.advance(HOUR);
    const cleared = patchSlaTarget(
      fixture.db,
      alice(),
      'critical',
      { resolutionHours: null, version: 1 },
      fixture.now()
    );
    expect(cleared).toMatchObject({
      responseHours: 1,
      resolutionHours: null,
      version: 2,
      updatedAt: iso(fixture.now()),
    });
    expect(targets()[0]).toEqual(cleared);
    expect(events('sla_target.updated')).toEqual([
      {
        priority: 'critical',
        responseHours: 1,
        resolutionHours: 8,
        version: 1,
      },
      {
        priority: 'critical',
        responseHours: 1,
        resolutionHours: null,
        version: 2,
      },
    ]);
  });

  it('keeps the response target within the resolution target, the stored one included', () => {
    expect(code(() => setTargets('high', 10, 8))).toBe('INVALID_SLA_TARGET');
    setTargets('high', 2, 8);
    expect(
      code(() =>
        patchSlaTarget(fixture.db, alice(), 'high', {
          responseHours: 9,
          version: 1,
        })
      )
    ).toBe('INVALID_SLA_TARGET');
    expect(targets()[1]).toMatchObject({ responseHours: 2, version: 1 });
    // Equal targets are allowed: the work must be started and finished in the same time.
    expect(setTargets('high', 8, 8).version).toBe(2);
  });

  it('enforces the bounds in the contract and in the schema itself', () => {
    for (const body of [
      { version: 0 },
      { responseHours: 0.2, version: 0 },
      { resolutionHours: 8760.5, version: 0 },
      { responseHours: 1, version: -1 },
      { responseHours: 1, version: 1.5 },
      { responseHours: 1, version: 0, priority: 'high' },
    ])
      expect(
        slaTargetPatchSchema.safeParse(body).success,
        JSON.stringify(body)
      ).toBe(false);
    const stamp = iso(fixture.now());
    const insert = fixture.db.prepare(
      'INSERT INTO sla_targets (user_id, priority, response_hours, resolution_hours, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
    );
    for (const [priority, response, resolution] of [
      ['urgent', 1, 2],
      ['high', 0.1, 2],
      ['high', 3, 2],
      ['high', 1, 9000],
    ])
      expect(() =>
        insert.run(alice(), priority, response, resolution, stamp, stamp)
      ).toThrow(/CHECK constraint/);
  });

  it("keeps each workspace's targets to itself", () => {
    setTargets('critical', 1, 4);
    setTargets('critical', 2, 8, fixture.bob.id);
    expect(targets()[0]).toMatchObject({ responseHours: 1, version: 1 });
    expect(targets(fixture.bob.id)[0]).toMatchObject({
      responseHours: 2,
      version: 1,
    });
  });
});

describe('service-level targets API', () => {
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
  async function token(scopes: string[]) {
    const minted = await data(
      owner()('/auth/tokens', {
        name: scopes.join(' '),
        password: PASSWORD,
        scopes,
        expiresInDays: 1,
      })
    );
    return (path: string, body?: unknown, method = 'GET') =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        ...(body === undefined ? {} : { body }),
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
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
  const set = (
    call: ReturnType<typeof as>,
    priority: string,
    body: Record<string, unknown>
  ) => call('/sla/targets/' + priority, body, 'PATCH');

  it('lets planners set targets that every role reads, recorded under their name', async () => {
    await invite('planner');
    const saved = await data(
      set(bob(), 'critical', {
        responseHours: 0.5,
        resolutionHours: 4,
        version: 0,
      })
    );
    expect(saved).toMatchObject({
      priority: 'critical',
      responseHours: 0.5,
      resolutionHours: 4,
      version: 1,
    });
    expect((await data(owner()('/sla/targets'))).items[0]).toEqual(saved);
    expect(
      fixture.db
        .prepare(
          "SELECT actor_id FROM audit_events WHERE user_id = ? AND event = 'sla_target.updated'"
        )
        .get(alice())!.actor_id
    ).toBe(fixture.bob.id);
    for (const role of ['technician', 'viewer']) {
      await data(
        owner()('/account/team/members/' + fixture.bob.id, { role }, 'PATCH')
      );
      expect((await data(bob()('/sla/targets'))).items[0].version).toBe(1);
      await refused(
        set(bob(), 'critical', { responseHours: 1, version: 1 }),
        403,
        'ROLE_FORBIDDEN'
      );
    }
  });

  it('reads with work-orders:read and changes with assets:write tokens', async () => {
    const reader = await token(['work-orders:read']);
    const writer = await token(['assets:write']);
    expect(
      (
        await data(
          writer(
            '/sla/targets/high',
            { resolutionHours: 24, version: 0 },
            'PATCH'
          )
        )
      ).version
    ).toBe(1);
    expect((await data(reader('/sla/targets'))).items[1]).toMatchObject({
      priority: 'high',
      responseHours: null,
      resolutionHours: 24,
    });
    await refused(
      reader('/sla/targets/high', { resolutionHours: 8, version: 1 }, 'PATCH'),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(writer('/sla/targets'), 403, 'INSUFFICIENT_SCOPE');
  });

  it('validates the priority, the body and the pair of targets', async () => {
    for (const priority of ['urgent', 'CRITICAL'])
      await refused(
        set(owner(), priority, { responseHours: 1, version: 0 }),
        400,
        'VALIDATION_ERROR'
      );
    for (const body of [
      {},
      { version: 0 },
      { responseHours: 0, version: 0 },
      { responseHours: '2', version: 0 },
      { resolutionHours: 9000, version: 0 },
      { responseHours: 1 },
      { responseHours: 1, version: 0, active: true },
    ])
      await refused(set(owner(), 'low', body), 400, 'VALIDATION_ERROR');
    await refused(
      set(owner(), 'low', {
        responseHours: 48,
        resolutionHours: 24,
        version: 0,
      }),
      400,
      'INVALID_SLA_TARGET'
    );
    await refused(
      owner()('/sla/targets', { responseHours: 1, version: 0 }, 'PATCH'),
      405
    );
  });

  it('keeps targets to their workspace and refuses stale versions', async () => {
    await data(
      set(owner(), 'medium', {
        responseHours: 8,
        resolutionHours: 48,
        version: 0,
      })
    );
    expect((await data(bob()('/sla/targets'))).items[2]).toMatchObject({
      priority: 'medium',
      responseHours: null,
      version: 0,
    });
    // Bob's first save creates his own targets and leaves Alice's alone.
    await data(set(bob(), 'medium', { responseHours: 1, version: 0 }));
    expect((await data(owner()('/sla/targets'))).items[2]).toMatchObject({
      responseHours: 8,
      version: 1,
    });
    await refused(
      set(owner(), 'medium', { responseHours: 4, version: 0 }),
      409,
      'VERSION_CONFLICT'
    );
    await refused(
      set(owner(), 'medium', { responseHours: 4, version: 2 }),
      409,
      'VERSION_CONFLICT'
    );
  });

  it('names the member who reclassified running work and refuses it after a breach', async () => {
    await data(
      set(owner(), 'critical', {
        responseHours: 1,
        resolutionHours: 4,
        version: 0,
      })
    );
    await invite('technician');
    const first = await data(
      bob()('/work-orders', { title: 'Guard rattling', priority: 'critical' })
    );
    const planned = await data(
      bob()(
        '/work-orders/' + first.id,
        { maintenanceType: 'inspection', version: first.version },
        'PATCH'
      )
    );
    expect(planned.sla).toEqual({ response: null, resolution: null });
    expect(
      fixture.db
        .prepare(
          "SELECT resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event = 'work_order.reclassified'"
        )
        .all(alice())
        .map((row) => ({
          ...row,
          metadata_json: JSON.parse(String(row.metadata_json)),
        }))
    ).toEqual([
      {
        resource_id: first.id,
        metadata_json: {
          maintenanceType: 'inspection',
          previousMaintenanceType: null,
          responseClockStopped: true,
          resolutionClockStopped: true,
        },
        actor_id: fixture.bob.id,
      },
    ]);
    const second = await data(
      bob()('/work-orders', { title: 'Belt slipping', priority: 'critical' })
    );
    fixture.advance(HOUR + 1);
    await refused(
      bob()(
        '/work-orders/' + second.id,
        { maintenanceType: 'preventive', version: second.version },
        'PATCH'
      ),
      409,
      'SLA_BREACHED'
    );
    expect(
      (await data(owner()('/work-orders/' + second.id))).sla
    ).toMatchObject({
      response: { state: 'breached' },
      resolution: { state: 'on_track' },
    });
  });

  it('starts the clocks of orders opened through the API and accepted requests', async () => {
    await data(
      set(owner(), 'high', {
        responseHours: 2,
        resolutionHours: 24,
        version: 0,
      })
    );
    const order = await data(
      owner()('/work-orders', { title: 'Seal failed', priority: 'high' })
    );
    expect(order.sla.response).toMatchObject({
      targetHours: 2,
      state: 'on_track',
    });
    const request = await data(
      owner()('/work-requests', {
        title: 'Smoke from motor',
        urgency: 'urgent',
      })
    );
    const accepted = await data(
      owner()(`/work-requests/${request.id}/accept`, { version: 1 })
    );
    expect(accepted.workOrder).toMatchObject({
      priority: 'high',
      maintenanceType: 'corrective',
      sla: { resolution: { targetHours: 24, state: 'on_track' } },
    });
    fixture.advance(3 * HOUR);
    const [listed] = (await data(owner()('/work-orders?priority=high&limit=1')))
      .items;
    expect(listed.sla.response.state).toBe('breached');
  });
});
