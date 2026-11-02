// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { insertOrder } from './operations';
import { LEVEL_ORDER_LIMIT } from './operations/levelling';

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
type Order = { id: string; version: number; scheduledWeek: string | null };
type Change = {
  workOrderId: string;
  fromWeek: string | null;
  toWeek: string | null;
  late: boolean;
};
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  code: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  expect((await value.json()).error.code).toBe(code);
}
const send = (
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  cookie = fixture.alice.cookie
) =>
  fixture.request(path, {
    method,
    cookie,
    ...(body === undefined ? {} : { body }),
  });
/** A second apart, so orders of equal priority and due date level oldest first. */
function order(title: string, body: Record<string, unknown>): Promise<Order> {
  fixture.advance(1000);
  return data(send('/work-orders', { title, ...body }));
}
const level = (body: Record<string, unknown> = {}, cookie?: string) =>
  send('/planning/schedule/level', body, 'POST', cookie);
const read = (target: Order): Promise<Order> =>
  data(send('/work-orders/' + target.id));
/** Each change as [title, from, to, late], titles looked up by ID. */
const moves = (result: { changes: Change[] }, titles: Record<string, string>) =>
  result.changes.map((change) => [
    titles[change.workOrderId],
    change.fromWeek,
    change.toWeek,
    change.late,
  ]);
const technician = (body: Record<string, unknown>) =>
  data(send('/technicians', body));
const titlesOf = (orders: Record<string, Order>) =>
  Object.fromEntries(
    Object.entries(orders).map(([title, value]) => [value.id, title])
  );

describe('proposing a levelled schedule', () => {
  it('fills weeks by priority, then due date, then age, within each craft', async () => {
    for (const name of ['Mechanical', 'Electrical'])
      await data(send('/crafts', { name }));
    await technician({ name: 'Ana', crafts: ['Mechanical'], weeklyHours: 40 });
    await technician({
      name: 'Volt Ltd',
      crafts: ['Electrical'],
      weeklyHours: 20,
    });
    const mechanical = { craft: 'Mechanical' };
    const orders = {
      lowest: await order('lowest', {
        ...mechanical,
        priority: 'low',
        estimatedHours: 30,
      }),
      critical: await order('critical', {
        ...mechanical,
        priority: 'critical',
        estimatedHours: 30,
      }),
      dueLater: await order('dueLater', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 20,
        dueAt: '2026-11-20T12:00:00.000Z',
      }),
      dueSoon: await order('dueSoon', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 20,
        dueAt: '2026-11-06T12:00:00.000Z',
      }),
      undated: await order('undated', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 20,
      }),
      electrical: await order('electrical', {
        craft: 'Electrical',
        estimatedHours: 15,
      }),
    };
    const proposal = await data(level());
    expect(proposal).toMatchObject({
      applied: false,
      weeks: ['2026-W44', '2026-W45', '2026-W46', '2026-W47'],
      unplaced: [],
      late: 0,
      skipped: { unestimated: 0, inactiveAssignee: 0, overLimit: 0 },
    });
    expect(proposal.planId).toMatch(/^[0-9a-f]{64}$/);
    expect(moves(proposal, titlesOf(orders))).toEqual([
      ['critical', null, '2026-W44', false],
      ['dueSoon', null, '2026-W45', false],
      ['dueLater', null, '2026-W45', false],
      ['undated', null, '2026-W46', false],
      ['electrical', null, '2026-W44', false],
      ['lowest', null, '2026-W47', false],
    ]);
    expect(proposal.changes[0]).toEqual({
      workOrderId: orders.critical.id,
      title: 'critical',
      priority: 'critical',
      riskClass: null,
      craft: 'Mechanical',
      assigneeId: null,
      estimatedHours: 30,
      dueAt: null,
      fromWeek: null,
      toWeek: '2026-W44',
      late: false,
      version: 1,
    });
    // The proposal carries the load it would leave, and nothing is written.
    const mechanicalRow = proposal.capacity.crafts.find(
      (row: { craft: string }) => row.craft === 'Mechanical'
    );
    expect(
      mechanicalRow.load.map(
        (cell: { plannedHours: number }) => cell.plannedHours
      )
    ).toEqual([30, 40, 20, 30]);
    expect(proposal.capacity.warnings).toEqual([]);
    expect(proposal.capacity.backlog.orders).toBe(0);
    expect(await read(orders.critical)).toMatchObject({
      scheduledWeek: null,
      version: 1,
    });
    // The same state proposes the same plan.
    expect((await data(level({ weeks: 4 }))).planId).toBe(proposal.planId);
    expect((await data(level({ weeks: 3 }))).planId).not.toBe(proposal.planId);
  });

  it('puts work on the most critical assets first among orders of one priority', async () => {
    await data(send('/crafts', { name: 'Mechanical' }));
    await technician({ name: 'Ana', crafts: ['Mechanical'], weeklyHours: 40 });
    const assessed = async (name: string, likelihood: number) => {
      const asset = await data(
        send('/assets', { name, equipmentType: 'Pump' })
      );
      await data(
        send(
          `/assets/${asset.id}/criticality`,
          {
            safety: 5,
            environment: 1,
            production: 3,
            cost: 1,
            likelihood,
            version: 0,
          },
          'PATCH'
        )
      );
      return asset.id;
    };
    const work = {
      craft: 'Mechanical',
      priority: 'medium',
      estimatedHours: 40,
    };
    // The fan's work is the oldest and due first, but a pump failure costs more.
    const orders = {
      fan: await order('fan', {
        ...work,
        assetId: await assessed('Fan', 1),
        dueAt: '2026-10-30T12:00:00.000Z',
      }),
      plain: await order('plain', work),
      pump: await order('pump', {
        ...work,
        assetId: await assessed('Pump', 4),
      }),
    };
    const proposal = await data(level());
    expect(moves(proposal, titlesOf(orders))).toEqual([
      ['pump', null, '2026-W44', false],
      ['fan', null, '2026-W45', true],
      ['plain', null, '2026-W46', false],
    ]);
    expect(
      proposal.changes.map(
        (change: { riskClass: string | null }) => change.riskClass
      )
    ).toEqual(['A', 'C', null]);
  });

  it('keeps weeks that fit, pulls work back to its due week and empties overloaded weeks', async () => {
    await data(send('/crafts', { name: 'Mechanical' }));
    await technician({ name: 'Ana', crafts: ['Mechanical'], weeklyHours: 40 });
    const omar = await technician({
      name: 'Omar',
      crafts: ['Mechanical'],
      weeklyHours: 0,
    });
    const mechanical = { craft: 'Mechanical' };
    const started = await order('started', {
      ...mechanical,
      estimatedHours: 25,
      scheduledWeek: '2026-W44',
    });
    await data(
      send(
        '/work-orders/' + started.id,
        { status: 'in_progress', version: 1 },
        'PATCH'
      )
    );
    const orders = {
      // 50 hours never fit 40-hour weeks.
      huge: await order('huge', {
        ...mechanical,
        priority: 'critical',
        estimatedHours: 50,
      }),
      overdue: await order('overdue', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 30,
        dueAt: '2026-10-20T08:00:00.000Z',
      }),
      dueNow: await order('dueNow', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 10,
        dueAt: '2026-10-30T08:00:00.000Z',
        scheduledWeek: '2026-W45',
      }),
      kept: await order('kept', {
        ...mechanical,
        estimatedHours: 10,
        scheduledWeek: '2026-W45',
      }),
      bumped: await order('bumped', {
        ...mechanical,
        priority: 'low',
        estimatedHours: 10,
        scheduledWeek: '2026-W44',
      }),
      pastWeek: await order('pastWeek', {
        ...mechanical,
        priority: 'low',
        estimatedHours: 6,
        scheduledWeek: '2026-W40',
      }),
    };
    // Left alone: no estimate, an inactive assignee, a week after the horizon.
    await order('unestimated', { ...mechanical, scheduledWeek: '2026-W44' });
    await order('omar', {
      ...mechanical,
      estimatedHours: 4,
      assigneeId: omar.id,
    });
    await data(
      send('/technicians/' + omar.id, { active: false, version: 1 }, 'PATCH')
    );
    const later = await order('later', {
      ...mechanical,
      estimatedHours: 4,
      scheduledWeek: '2026-W50',
    });
    const proposal = await data(level({ weeks: 2 }));
    // started takes 25 h of W44 first. overdue (due W43) can only be late; dueNow moves
    // back into its due week; kept stays; bumped loses its week and pastWeek keeps its
    // old one, since neither fits any more.
    expect(moves(proposal, titlesOf(orders))).toEqual([
      ['overdue', null, '2026-W45', true],
      ['dueNow', '2026-W45', '2026-W44', false],
      ['bumped', '2026-W44', null, false],
    ]);
    expect(
      proposal.unplaced.map(
        (item: {
          workOrderId: string;
          week: string | null;
          reason: string;
        }) => [titlesOf(orders)[item.workOrderId], item.week, item.reason]
      )
    ).toEqual([
      ['huge', null, 'too_large'],
      ['bumped', '2026-W44', 'no_room'],
      ['pastWeek', '2026-W40', 'no_room'],
    ]);
    expect(proposal.late).toBe(1);
    expect(proposal.skipped).toEqual({
      unestimated: 1,
      inactiveAssignee: 1,
      overLimit: 0,
    });
    expect(
      proposal.capacity.totals.map(
        (cell: { plannedHours: number }) => cell.plannedHours
      )
    ).toEqual([35, 40]);
    expect(proposal.capacity.later).toEqual({ orders: 1, estimatedHours: 4 });
    expect(await read(later)).toMatchObject({ scheduledWeek: '2026-W50' });
  });

  it('keeps each assignee within their own hours', async () => {
    await data(send('/crafts', { name: 'Mechanical' }));
    const ana = await technician({
      name: 'Ana',
      crafts: ['Mechanical'],
      weeklyHours: 20,
    });
    await technician({ name: 'Ben', crafts: ['Mechanical'], weeklyHours: 20 });
    const mechanical = { craft: 'Mechanical' };
    const orders = {
      first: await order('first', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 15,
        assigneeId: ana.id,
      }),
      second: await order('second', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 10,
        assigneeId: ana.id,
      }),
      tooMuch: await order('tooMuch', {
        ...mechanical,
        priority: 'high',
        estimatedHours: 25,
        assigneeId: ana.id,
      }),
      anyone: await order('anyone', { ...mechanical, estimatedHours: 10 }),
    };
    const proposal = await data(level({ weeks: 2 }));
    expect(moves(proposal, titlesOf(orders))).toEqual([
      ['first', null, '2026-W44', false],
      ['second', null, '2026-W45', false],
      ['anyone', null, '2026-W44', false],
    ]);
    expect(proposal.unplaced).toMatchObject([
      { workOrderId: orders.tooMuch.id, reason: 'too_large' },
    ]);
  });
});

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

  it('limits how often a workspace applies a levelled schedule', async () => {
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

describe('levelling bounds', () => {
  it(`levels at most ${LEVEL_ORDER_LIMIT} orders a run, most urgent first`, async () => {
    await technician({ name: 'Ana', weeklyHours: 168 });
    const now = fixture.now();
    const ids = transaction(fixture.db, () =>
      Array.from({ length: LEVEL_ORDER_LIMIT + 1 }, (_, index) =>
        insertOrder(
          fixture.db,
          fixture.alice.id,
          {
            title: 'Bulk ' + index,
            description: '',
            priority: index === LEVEL_ORDER_LIMIT ? 'critical' : 'low',
            estimatedHours: 0.25,
          },
          now + index
        )
      )
    );
    const proposal = await data(level({ weeks: 1 }));
    expect(proposal.skipped.overLimit).toBe(1);
    expect(proposal.changes).toHaveLength(LEVEL_ORDER_LIMIT);
    // The critical order, created last, is levelled first; the newest low one waits.
    expect(proposal.changes[0].workOrderId).toBe(ids[LEVEL_ORDER_LIMIT]);
    expect(
      proposal.changes.some(
        (change: Change) => change.workOrderId === ids[LEVEL_ORDER_LIMIT - 1]
      )
    ).toBe(false);
  });
});
