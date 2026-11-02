// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { configureWebhookDispatch, dispatchWebhooks } from './operations';
import type { WebhookRequest } from './webhook-transport';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let sent: WebhookRequest[];
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  sent = [];
  restore = configureWebhookDispatch({
    automatic: false,
    transport: async (request) => {
      sent.push(request);
      return { status: 204 };
    },
  });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

const PASSWORD = 'Test-only-password-2026';
type Order = { id: string; version: number };
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  code?: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  const error = (await value.json()).error;
  if (code) expect(error.code).toBe(code);
  return error as { code: string; message: string };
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
    alice()('/auth/tokens', {
      name: scopes.join(' '),
      password: PASSWORD,
      scopes,
      expiresInDays: 1,
    })
  );
  return withToken(minted.secret as string);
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
}
const craft = (name: string) => data(alice()('/crafts', { name }));
const technician = (body: Record<string, unknown>) =>
  data(alice()('/technicians', body));
const create = (body: Record<string, unknown>) => alice()('/work-orders', body);
const order = (body: Record<string, unknown>) => data(create(body));
const patch = (target: Order, body: Record<string, unknown>) =>
  alice()(
    '/work-orders/' + target.id,
    { version: target.version, ...body },
    'PATCH'
  );
const events = () =>
  fixture.db
    .prepare(
      "SELECT event, resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event LIKE 'work_order.%' ORDER BY seq"
    )
    .all(fixture.alice.id)
    .map((row) => ({
      event: String(row.event),
      resourceId: String(row.resource_id),
      metadata: JSON.parse(String(row.metadata_json)),
      actorId: row.actor_id,
    }));
/** A workspace with two crafts, Ana (mechanical) and Volt Ltd (electrical). */
async function crew() {
  await craft('Mechanical');
  await craft('Electrical');
  const ana = await technician({
    name: 'Ana Ruiz',
    crafts: ['Mechanical'],
    weeklyHours: 38,
  });
  const volt = await technician({ name: 'Volt Ltd', crafts: ['Electrical'] });
  return { ana, volt };
}

describe('assigning work orders', () => {
  it('creates an assigned order with a craft and estimate and audits the assignment', async () => {
    const { ana } = await crew();
    const created = await order({
      title: 'Replace drive belt',
      assigneeId: ana.id,
      craft: 'mechanical',
      estimatedHours: 2.5,
    });
    expect(created).toMatchObject({
      assigneeId: ana.id,
      assigneeName: 'Ana Ruiz',
      craft: 'Mechanical',
      estimatedHours: 2.5,
    });
    expect(
      events().map((item) => [item.event, item.metadata, item.resourceId])
    ).toEqual([
      ['work_order.created', {}, created.id],
      [
        'work_order.assigned',
        { assigneeId: ana.id, previousAssigneeId: null },
        created.id,
      ],
    ]);
    const plain = await order({ title: 'Inspect guard' });
    expect(plain).toMatchObject({
      assigneeId: null,
      assigneeName: null,
      craft: null,
      estimatedHours: null,
    });
    expect(
      events().filter((item) => item.resourceId === plain.id)
    ).toHaveLength(1);
  });

  it('reassigns and unassigns by PATCH, keeping fields that are omitted', async () => {
    const { ana, volt } = await crew();
    let current = await order({ title: 'Fix lighting' });
    current = await data(
      patch(current, { assigneeId: volt.id, craft: 'Electrical' })
    );
    current = await data(patch(current, { estimatedHours: 4 }));
    expect(current).toMatchObject({
      assigneeId: volt.id,
      craft: 'Electrical',
      estimatedHours: 4,
    });
    current = await data(
      patch(current, { assigneeId: ana.id, craft: 'Mechanical' })
    );
    current = await data(patch(current, { assigneeId: null }));
    expect(current).toMatchObject({
      assigneeId: null,
      assigneeName: null,
      craft: 'Mechanical',
      estimatedHours: 4,
    });
    current = await data(patch(current, { craft: null, estimatedHours: null }));
    expect(current).toMatchObject({ craft: null, estimatedHours: null });
    expect(
      events()
        .filter((item) => item.event !== 'work_order.updated')
        .map((item) => [item.event, item.metadata])
    ).toEqual([
      ['work_order.created', {}],
      [
        'work_order.assigned',
        { assigneeId: volt.id, previousAssigneeId: null },
      ],
      [
        'work_order.assigned',
        { assigneeId: ana.id, previousAssigneeId: volt.id },
      ],
      ['work_order.unassigned', { previousAssigneeId: ana.id }],
    ]);
  });

  it('validates the assignment fields', async () => {
    const created = await order({ title: 'Grease bearings' });
    for (const body of [
      { estimatedHours: 0 },
      { estimatedHours: -1 },
      { estimatedHours: 10000.5 },
      { estimatedHours: '2' },
      { craft: '' },
      { craft: 'x'.repeat(61) },
      { assigneeId: 'ana' },
    ]) {
      await refused(
        alice()('/work-orders', { title: 'Invalid', ...body }),
        400,
        'VALIDATION_ERROR'
      );
      await refused(patch(created, body), 400, 'VALIDATION_ERROR');
    }
    await refused(
      create({ title: 'Unknown', craft: 'Plumbing' }),
      400,
      'UNKNOWN_CRAFT'
    );
    expect(
      (await order({ title: 'Big job', estimatedHours: 10000 })).estimatedHours
    ).toBe(10000);
  });

  it('assigns only active technicians of the workspace', async () => {
    const { ana } = await crew();
    const created = await order({ title: 'Align pump' });
    const foreign = await data(bob()('/technicians', { name: 'Bob crew' }));
    await refused(patch(created, { assigneeId: foreign.id }), 404);
    await refused(
      create({ title: 'Foreign', assigneeId: foreign.id }),
      404,
      'NOT_FOUND'
    );
    const assigned = await data(patch(created, { assigneeId: ana.id }));
    await data(
      alice()(
        '/technicians/' + ana.id,
        { active: false, version: ana.version },
        'PATCH'
      )
    );
    // Work already assigned stays with them while other fields change...
    const edited = await data(
      patch(assigned, { title: 'Align pump coupling' })
    );
    expect(edited.assigneeId).toBe(ana.id);
    // ...but nobody new is given to an inactive technician.
    const error = await refused(
      create({ title: 'New job', assigneeId: ana.id }),
      409,
      'TECHNICIAN_INACTIVE'
    );
    expect(error.message).toBe(
      'Ana Ruiz is inactive. Assign an active technician.'
    );
    const other = await order({ title: 'Other job' });
    await refused(
      patch(other, { assigneeId: ana.id }),
      409,
      'TECHNICIAN_INACTIVE'
    );
  });

  it('gives work that names a craft only to someone who holds it', async () => {
    const { ana, volt } = await crew();
    const mismatch = await refused(
      create({
        title: 'Rewire panel',
        craft: 'Electrical',
        assigneeId: ana.id,
      }),
      409,
      'CRAFT_MISMATCH'
    );
    expect(mismatch.message).toBe(
      'Ana Ruiz does not hold the Electrical craft.'
    );
    const created = await order({
      title: 'Rewire panel',
      craft: 'Electrical',
      assigneeId: volt.id,
    });
    await refused(
      patch(created, { craft: 'Mechanical' }),
      409,
      'CRAFT_MISMATCH'
    );
    await refused(
      patch(created, { assigneeId: ana.id }),
      409,
      'CRAFT_MISMATCH'
    );
    // Changing both together is consistent.
    const moved = await data(
      patch(created, { assigneeId: ana.id, craft: 'Mechanical' })
    );
    expect(moved).toMatchObject({
      assigneeName: 'Ana Ruiz',
      craft: 'Mechanical',
    });
    // Taking the craft away from Ana later does not undo work already assigned.
    await data(
      alice()(
        '/technicians/' + ana.id,
        { crafts: [], version: ana.version },
        'PATCH'
      )
    );
    expect((await data(patch(moved, { estimatedHours: 3 }))).assigneeId).toBe(
      ana.id
    );
    // Without a craft anyone active may be assigned.
    const general = await order({ title: 'Tidy store', assigneeId: ana.id });
    expect(general.craft).toBeNull();
  });

  it('keeps retired crafts on the orders that already name them', async () => {
    const mechanical = await craft('Mechanical');
    const created = await order({ title: 'Overhaul', craft: 'Mechanical' });
    await data(
      alice()(
        '/crafts/' + mechanical.id,
        { name: 'Mechanical fitting', active: false, version: 1 },
        'PATCH'
      )
    );
    // The order follows the rename and keeps the retired craft through other edits.
    const edited = await data(patch(created, { estimatedHours: 6 }));
    expect(edited.craft).toBe('Mechanical fitting');
    const resent = await data(patch(edited, { craft: 'MECHANICAL FITTING' }));
    expect(resent.craft).toBe('Mechanical fitting');
    await refused(
      create({ title: 'Another', craft: 'Mechanical fitting' }),
      400,
      'UNKNOWN_CRAFT'
    );
  });

  it('changes the assignee only while the work is still to be done', async () => {
    const { ana, volt } = await crew();
    let current = await order({
      title: 'Inspect conveyor',
      assigneeId: ana.id,
    });
    current = await data(patch(current, { status: 'in_progress' }));
    current = await data(patch(current, { status: 'completed' }));
    const closed = await refused(
      patch(current, { assigneeId: volt.id }),
      409,
      'ORDER_CLOSED'
    );
    expect(closed.message).toMatch(/Reopen/);
    await refused(patch(current, { assigneeId: null }), 409, 'ORDER_CLOSED');
    // Corrections to the plan are still allowed on finished work.
    current = await data(patch(current, { estimatedHours: 1.5, craft: null }));
    expect(current).toMatchObject({
      assigneeId: ana.id,
      estimatedHours: 1.5,
      status: 'completed',
    });
    // Reopening and reassigning in one request leaves the order open.
    current = await data(
      patch(current, { status: 'open', assigneeId: volt.id })
    );
    expect(current).toMatchObject({ status: 'open', assigneeId: volt.id });
    await refused(
      patch(current, { status: 'cancelled', assigneeId: ana.id }),
      409,
      'ORDER_CLOSED'
    );
    // Cancelling keeps the assignee on record.
    current = await data(patch(current, { status: 'cancelled' }));
    expect(current.assigneeId).toBe(volt.id);
  });

  it('answers a stale version without changing the assignment', async () => {
    const { ana, volt } = await crew();
    const created = await order({ title: 'Fix leak', assigneeId: ana.id });
    await data(patch(created, { assigneeId: volt.id }));
    await refused(
      patch(created, { assigneeId: null }),
      409,
      'VERSION_CONFLICT'
    );
    expect((await data(alice()('/work-orders/' + created.id))).assigneeId).toBe(
      volt.id
    );
  });

  it('follows renamed crafts, members and contractors', async () => {
    const mechanical = await craft('Mechanical');
    const own = await technician({ memberId: fixture.alice.id });
    const created = await order({
      title: 'Check pressure',
      assigneeId: own.id,
    });
    expect(created.assigneeName).toBe('alice');
    fixture.db
      .prepare('UPDATE users SET name = ? WHERE id = ?')
      .run('Alice Moreau', fixture.alice.id);
    await data(
      alice()(
        '/crafts/' + mechanical.id,
        { name: 'Fitting', version: 1 },
        'PATCH'
      )
    );
    await data(
      alice()(
        '/technicians/' + own.id,
        { crafts: ['Fitting'], version: 1 },
        'PATCH'
      )
    );
    const updated = await data(patch(created, { craft: 'fitting' }));
    expect(updated).toMatchObject({
      assigneeName: 'Alice Moreau',
      craft: 'Fitting',
    });
  });
});

describe('access to assignment', () => {
  it('lets technicians assign work and keeps viewers to reading it', async () => {
    const { ana } = await crew();
    await join('technician');
    const created = await data(
      bob()('/work-orders', {
        title: 'Member job',
        assigneeId: ana.id,
        craft: 'Mechanical',
        estimatedHours: 1,
      })
    );
    expect(
      events().find((item) => item.event === 'work_order.assigned')
    ).toMatchObject({ resourceId: created.id, actorId: fixture.bob.id });
    await data(
      alice()(
        '/account/team/members/' + fixture.bob.id,
        { role: 'viewer' },
        'PATCH'
      )
    );
    expect((await data(bob()('/work-orders/' + created.id))).assigneeName).toBe(
      'Ana Ruiz'
    );
    await refused(
      bob()(
        '/work-orders/' + created.id,
        { assigneeId: null, version: created.version },
        'PATCH'
      ),
      403,
      'ROLE_FORBIDDEN'
    );
  });

  it('assigns with work-orders:write tokens only', async () => {
    const { ana } = await crew();
    const created = await order({ title: 'Token job' });
    const reader = await token(['work-orders:read']);
    const writer = await token(['work-orders:write']);
    await refused(
      reader(
        '/work-orders/' + created.id,
        { assigneeId: ana.id, version: 1 },
        'PATCH'
      ),
      403,
      'INSUFFICIENT_SCOPE'
    );
    expect(
      (
        await data(
          writer(
            '/work-orders/' + created.id,
            { assigneeId: ana.id, version: 1 },
            'PATCH'
          )
        )
      ).assigneeId
    ).toBe(ana.id);
  });

  it('keeps assignments private to the workspace', async () => {
    const { ana } = await crew();
    const created = await order({ title: 'Private job', assigneeId: ana.id });
    await refused(bob()('/work-orders/' + created.id), 404);
    expect((await data(bob()('/work-orders?assigneeId=' + ana.id))).total).toBe(
      0
    );
    await refused(
      bob()('/work-orders', { title: 'Steal', assigneeId: ana.id }),
      404
    );
    await refused(
      bob()('/work-orders', { title: 'Steal', craft: 'Mechanical' }),
      400,
      'UNKNOWN_CRAFT'
    );
  });
});

describe('workload', () => {
  it('filters orders by assignee and craft and totals open work per technician', async () => {
    const { ana, volt } = await crew();
    const belt = await order({
      title: 'Belt',
      assigneeId: ana.id,
      craft: 'Mechanical',
      estimatedHours: 3,
    });
    await order({ title: 'Bearing', assigneeId: ana.id, estimatedHours: 1.5 });
    await order({ title: 'Guard', assigneeId: ana.id });
    const panel = await order({
      title: 'Panel',
      assigneeId: volt.id,
      craft: 'Electrical',
      estimatedHours: 8,
    });
    await order({ title: 'Unassigned', craft: 'Mechanical' });
    const started = await data(patch(belt, { status: 'in_progress' }));
    await data(patch(panel, { status: 'cancelled' }));
    const titles = async (query: string) =>
      (await data(alice()('/work-orders' + query))).items
        .map((item: { title: string }) => item.title)
        .sort();
    expect(await titles('?assigneeId=' + ana.id)).toEqual([
      'Bearing',
      'Belt',
      'Guard',
    ]);
    expect(await titles('?craft=MECHANICAL')).toEqual(['Belt', 'Unassigned']);
    expect(
      await titles(`?craft=Mechanical&assigneeId=${ana.id}&status=in_progress`)
    ).toEqual(['Belt']);
    expect(await titles('?craft=Plumbing')).toEqual([]);
    await refused(alice()('/work-orders?assigneeId=ana'), 400);
    const load = async (id: string) => data(alice()('/technicians/' + id));
    expect(await load(ana.id)).toMatchObject({
      openOrders: 3,
      openEstimatedHours: 4.5,
    });
    // Cancelled and completed work no longer counts.
    expect(await load(volt.id)).toMatchObject({
      openOrders: 0,
      openEstimatedHours: 0,
    });
    await data(patch(started, { status: 'completed' }));
    expect(await load(ana.id)).toMatchObject({
      openOrders: 2,
      openEstimatedHours: 1.5,
    });
  });

  it('enforces the estimate bounds in the schema itself', async () => {
    const created = await order({ title: 'Bounded' });
    for (const value of [0, -2, 10001])
      expect(() =>
        fixture.db
          .prepare('UPDATE work_orders SET estimated_hours = ? WHERE id = ?')
          .run(value, created.id)
      ).toThrow(/CHECK/);
  });
});

describe('assignment webhooks', () => {
  it('announces each assignment with the order, and never an unassignment', async () => {
    const { ana, volt } = await crew();
    await data(
      alice()('/account/webhooks', {
        name: 'Crew phones',
        url: 'https://hooks.example.com/assigned',
        events: ['work_order.assigned'],
        password: PASSWORD,
      })
    );
    let current = await order({
      title: 'Swap motor',
      assigneeId: ana.id,
      estimatedHours: 5,
    });
    current = await data(patch(current, { assigneeId: volt.id }));
    current = await data(patch(current, { assigneeId: null }));
    await order({ title: 'Not assigned' });
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(2);
    const bodies = sent.map((item) => JSON.parse(item.body));
    expect(bodies.map((item) => item.event)).toEqual([
      'work_order.assigned',
      'work_order.assigned',
    ]);
    // Each payload is the order as it was when that assignment was made.
    expect(
      bodies
        .map((item) => [
          item.data.workOrder.assigneeName,
          item.data.workOrder.assigneeId,
        ])
        .sort()
    ).toEqual([
      ['Ana Ruiz', ana.id],
      ['Volt Ltd', volt.id],
    ]);
    for (const body of bodies)
      expect(body.data.workOrder).toMatchObject({
        id: current.id,
        title: 'Swap motor',
        estimatedHours: 5,
      });
  });
});

describe('my work', () => {
  it("lists the member's own open orders by priority, then due date, then age", async () => {
    await join('technician');
    await craft('Mechanical');
    const own = await technician({
      memberId: fixture.bob.id,
      crafts: ['Mechanical'],
    });
    const other = await technician({ name: 'Volt Ltd' });
    const day = 86400000;
    const due = (days: number) =>
      new Date(fixture.now() + days * day).toISOString();
    const make = async (title: string, body: Record<string, unknown>) => {
      fixture.advance(1000);
      return order({ title, assigneeId: own.id, ...body });
    };
    const lowLate = await make('Low, due later', {
      priority: 'low',
      dueAt: due(2),
    });
    const highUndated = await make('High, undated', { priority: 'high' });
    const highSoon = await make('High, due soon', {
      priority: 'high',
      dueAt: due(1),
    });
    const critical = await make('Critical', { priority: 'critical' });
    const highLater = await make('High, due later', {
      priority: 'high',
      dueAt: due(3),
    });
    const newerUndated = await make('High, undated, newer', {
      priority: 'high',
    });
    const started = await data(
      patch(await make('Medium, started', { priority: 'medium' }), {
        status: 'in_progress',
      })
    );
    const done = await make('Done', { priority: 'critical' });
    await data(patch(done, { status: 'in_progress' }));
    await data(patch({ ...done, version: 2 }, { status: 'completed' }));
    await order({ title: 'Someone else', assigneeId: other.id });
    await order({ title: 'Nobody' });
    const mine = await data(bob()('/my-work'));
    expect(mine.technician).toMatchObject({
      id: own.id,
      name: 'bob',
      openOrders: 7,
    });
    expect(mine.items.map((item: { id: string }) => item.id)).toEqual([
      critical.id,
      highSoon.id,
      highLater.id,
      highUndated.id,
      newerUndated.id,
      started.id,
      lowLate.id,
    ]);
    expect(mine).toMatchObject({ total: 7, limit: 50, offset: 0 });
    const page = await data(bob()('/my-work?limit=2&offset=2'));
    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      highLater.id,
      highUndated.id,
    ]);
    expect(page.total).toBe(7);
    await refused(bob()('/my-work?limit=0'), 400);
    await refused(bob()('/my-work?status=open'), 400);
  });

  it('is empty, naming no technician, for someone without a technician record', async () => {
    await crew();
    await join('viewer');
    expect(await data(bob()('/my-work'))).toEqual({
      technician: null,
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
    // In his own workspace Bob has no technicians at all.
    await data(
      bob()('/account/memberships/active', { workspaceId: fixture.bob.id })
    );
    expect((await data(bob()('/my-work'))).technician).toBeNull();
  });

  it("lets viewers read their queue and tokens read their owner's", async () => {
    const own = await technician({ memberId: fixture.alice.id });
    const job = await order({ title: 'Owner job', assigneeId: own.id });
    const reader = await token(['work-orders:read']);
    const mine = await data(reader('/my-work'));
    expect(mine.technician.id).toBe(own.id);
    expect(mine.items.map((item: { id: string }) => item.id)).toEqual([job.id]);
    const other = await token(['assets:read']);
    await refused(other('/my-work'), 403, 'INSUFFICIENT_SCOPE');
    await join('viewer');
    const viewer = await technician({ memberId: fixture.bob.id });
    await order({ title: 'Viewer job', assigneeId: viewer.id });
    expect(
      (await data(bob()('/my-work'))).items.map(
        (item: { title: string }) => item.title
      )
    ).toEqual(['Viewer job']);
  });

  it('keeps listing work while the record is inactive, until it is moved', async () => {
    await join('technician');
    const own = await technician({ memberId: fixture.bob.id });
    const job = await order({ title: 'Pending job', assigneeId: own.id });
    await data(
      alice()('/technicians/' + own.id, { active: false, version: 1 }, 'PATCH')
    );
    expect((await data(bob()('/my-work'))).items).toHaveLength(1);
    const ana = await technician({ name: 'Ana Ruiz' });
    await data(patch(job, { assigneeId: ana.id }));
    expect((await data(bob()('/my-work'))).total).toBe(0);
  });
});
