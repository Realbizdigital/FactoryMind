// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  alice,
  bob,
  craft,
  create,
  crew,
  data,
  events,
  fixture,
  join,
  order,
  patch,
  refused,
  setupWorkAssignmentFixture,
  technician,
  token,
} from './work-assignment.fixtures';

setupWorkAssignmentFixture();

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
