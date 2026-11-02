// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { dispatchWebhooks } from './operations';
import {
  alice,
  bob,
  craft,
  crew,
  data,
  fixture,
  join,
  order,
  PASSWORD,
  patch,
  refused,
  sent,
  setupWorkAssignmentFixture,
  technician,
  token,
} from './work-assignment.fixtures';

setupWorkAssignmentFixture();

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
