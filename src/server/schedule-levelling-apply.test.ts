// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  data,
  fixture,
  level,
  order,
  PASSWORD,
  read,
  refused,
  send,
  setupLevellingFixture,
  technician,
} from './schedule-levelling.fixtures';

setupLevellingFixture();

describe('applying a levelled schedule', () => {
  async function workshop() {
    await data(send('/crafts', { name: 'Mechanical' }));
    const ana = await technician({
      name: 'Ana',
      crafts: ['Mechanical'],
      weeklyHours: 10,
    });
    return {
      ana,
      first: await order('first', {
        craft: 'Mechanical',
        priority: 'high',
        estimatedHours: 8,
      }),
      second: await order('second', {
        craft: 'Mechanical',
        estimatedHours: 8,
        scheduledWeek: '2026-W44',
      }),
    };
  }
  const events = () =>
    fixture.db
      .prepare(
        "SELECT event, resource_id, metadata_json FROM audit_events WHERE user_id = ? AND event IN ('work_order.scheduled','work_order.unscheduled','work_schedule.levelled') ORDER BY seq"
      )
      .all(fixture.alice.id)
      .map((row) => [
        String(row.event),
        row.resource_id,
        JSON.parse(String(row.metadata_json)),
      ]);

  it('writes exactly the proposal, with versions and an audit event per order', async () => {
    const { first, second } = await workshop();
    const before = events().length;
    const proposal = await data(level({ weeks: 2 }));
    const applied = await data(
      level({ weeks: 2, apply: true, planId: proposal.planId })
    );
    expect(applied).toMatchObject({
      applied: true,
      planId: proposal.planId,
      changes: proposal.changes,
    });
    expect(await read(first)).toMatchObject({
      scheduledWeek: '2026-W44',
      version: 2,
    });
    expect(await read(second)).toMatchObject({
      scheduledWeek: '2026-W45',
      version: 2,
    });
    expect(events().slice(before)).toEqual([
      [
        'work_order.scheduled',
        first.id,
        { week: '2026-W44', previousWeek: null, levelled: true },
      ],
      [
        'work_order.scheduled',
        second.id,
        { week: '2026-W45', previousWeek: '2026-W44', levelled: true },
      ],
      ['work_schedule.levelled', null, { weeks: 2, changed: 2, unplaced: 0 }],
    ]);
    // Levelled again, nothing moves and nothing is recorded.
    const settled = await data(level({ weeks: 2 }));
    expect(settled.changes).toEqual([]);
    await data(level({ weeks: 2, apply: true, planId: settled.planId }));
    expect(events().slice(before)).toHaveLength(3);
  });

  it('refuses a proposal the work has moved on from, and writes nothing', async () => {
    const { ana, first, second } = await workshop();
    const proposal = await data(level({ weeks: 2 }));
    await data(
      send(
        '/work-orders/' + second.id,
        { estimatedHours: 2, version: 1 },
        'PATCH'
      )
    );
    await refused(
      level({ weeks: 2, apply: true, planId: proposal.planId }),
      409,
      'VERSION_CONFLICT'
    );
    expect(await read(first)).toMatchObject({
      scheduledWeek: null,
      version: 1,
    });
    // Fewer hours change the plan too.
    const fresh = await data(level({ weeks: 2 }));
    expect(fresh.changes).toHaveLength(1);
    await data(
      send('/technicians/' + ana.id, { weeklyHours: 5, version: 1 }, 'PATCH')
    );
    await refused(
      level({ weeks: 2, apply: true, planId: fresh.planId }),
      409,
      'VERSION_CONFLICT'
    );
  });

  it('validates the request', async () => {
    for (const body of [
      { apply: true },
      { weeks: 0 },
      { weeks: 13 },
      { weeks: '4' },
      { apply: true, planId: 'abc' },
      { apply: 'yes', planId: 'a'.repeat(64) },
      { weeks: 4, extra: true },
    ])
      await refused(level(body), 400, 'VALIDATION_ERROR');
  });

  it('limits how often one caller applies a levelled schedule', async () => {
    const { planId } = await data(level({ weeks: 1 }));
    for (let attempt = 0; attempt < 30; attempt += 1)
      await data(level({ weeks: 1, apply: true, planId }));
    await refused(
      level({ weeks: 1, apply: true, planId }),
      429,
      'RATE_LIMITED'
    );
    // Proposals are not limited.
    await data(level({ weeks: 1 }));
  });
});

describe('who may level the schedule', () => {
  async function join(role: string) {
    const invite = await data(
      send('/account/team/invitations', { role, expiresInDays: 3 })
    );
    const bob = (path: string, body: unknown) =>
      send(path, body, 'POST', fixture.bob.cookie);
    await data(bob('/account/memberships/accept', { code: invite.code }));
    await data(
      bob('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
  }

  it('needs work-orders:write: technicians may, viewers and read-only tokens may not', async () => {
    await technician({ name: 'Ana', weeklyHours: 10 });
    const work = await order('Inspect', { estimatedHours: 2 });
    await join('viewer');
    await refused(level({}, fixture.bob.cookie), 403, 'ROLE_FORBIDDEN');
    await data(
      send(
        '/account/team/members/' + fixture.bob.id,
        { role: 'technician' },
        'PATCH'
      )
    );
    const proposal = await data(level({}, fixture.bob.cookie));
    await data(
      level({ apply: true, planId: proposal.planId }, fixture.bob.cookie)
    );
    expect(await read(work)).toMatchObject({ scheduledWeek: '2026-W44' });
    const actor = fixture.db
      .prepare(
        "SELECT actor_id FROM audit_events WHERE event = 'work_schedule.levelled'"
      )
      .get()!;
    expect(actor.actor_id).toBe(fixture.bob.id);
    const minted = await data(
      send('/auth/tokens', {
        name: 'Reader',
        password: PASSWORD,
        scopes: ['work-orders:read'],
        expiresInDays: 1,
      })
    );
    await refused(
      fixture.request('/planning/schedule/level', {
        method: 'POST',
        cookie: '',
        origin: '',
        body: {},
        headers: { Authorization: 'Bearer ' + minted.secret },
      }),
      403,
      'INSUFFICIENT_SCOPE'
    );
  });

  it("never sees or moves another account's work", async () => {
    await technician({ name: 'Ana', weeklyHours: 10 });
    const alices = await order('Alice work', { estimatedHours: 2 });
    await data(
      send(
        '/technicians',
        { name: 'Bob crew', weeklyHours: 10 },
        'POST',
        fixture.bob.cookie
      )
    );
    const proposal = await data(level({}, fixture.bob.cookie));
    expect(proposal.changes).toEqual([]);
    await data(
      level({ apply: true, planId: proposal.planId }, fixture.bob.cookie)
    );
    expect(await read(alices)).toMatchObject({ scheduledWeek: null });
  });
});
