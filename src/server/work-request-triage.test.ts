// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { transaction } from './database';
import { dispatchWebhooks, WORK_ORDER_LIMIT } from './operations';
import {
  accept,
  alice,
  bob,
  data,
  decline,
  events,
  fixture,
  join,
  machine,
  PASSWORD,
  refused,
  report,
  sent,
  setupWorkRequestFixture,
} from './work-requests.fixtures';

setupWorkRequestFixture();

describe('triage', () => {
  it('accepts a request into a linked work order with the mapped priority', async () => {
    const conveyor = await machine();
    await join('planner');
    const request = await data(
      report({
        assetId: conveyor.id,
        title: 'Belt slipping',
        description: 'Stalls under load.',
        location: 'Line 3',
        urgency: 'urgent',
      })
    );
    const accepted = await data(
      bob()(`/work-requests/${request.id}/accept`, {
        version: 1,
        note: 'Fit a new belt at the next stop',
      })
    );
    expect(accepted.workOrder).toMatchObject({
      title: 'Belt slipping',
      description: 'Stalls under load.\n\nLocation: Line 3',
      priority: 'high',
      maintenanceType: 'corrective',
      assetId: conveyor.id,
      status: 'open',
      dueAt: null,
      workRequestId: request.id,
    });
    expect(accepted.workRequest).toMatchObject({
      status: 'accepted',
      workOrderId: accepted.workOrder.id,
      decisionNote: 'Fit a new belt at the next stop',
      decidedBy: fixture.bob.id,
      decidedByName: 'bob',
      decidedAt: new Date(fixture.now()).toISOString(),
      version: 2,
    });
    expect(
      (await data(alice()('/work-orders/' + accepted.workOrder.id)))
        .workRequestId
    ).toBe(request.id);
    const log = await events();
    expect(
      log.find((item) => item.event === 'work_request.accepted')
    ).toMatchObject({
      resourceId: request.id,
      actorId: fixture.bob.id,
      metadata: {
        number: 'WR-000001',
        workOrderId: accepted.workOrder.id,
        priority: 'high',
      },
    });
    expect(
      log.find((item) => item.event === 'work_order.created')?.resourceId
    ).toBe(accepted.workOrder.id);
  });

  it('maps every urgency and applies the triager overrides', async () => {
    const conveyor = await machine();
    const press = await machine('Press 4');
    const priorities: Record<string, string> = {};
    for (const urgency of ['low', 'normal', 'urgent']) {
      const request = await data(
        report({ title: 'Check ' + urgency, urgency })
      );
      priorities[urgency] = (await data(accept(request))).workOrder.priority;
    }
    expect(priorities).toEqual({
      low: 'low',
      normal: 'medium',
      urgent: 'high',
    });
    const request = await data(
      report({ assetId: conveyor.id, title: 'Squeal', urgency: 'low' })
    );
    const dueAt = new Date(fixture.now() + 86400000).toISOString();
    const { workOrder } = await data(
      accept(request, {
        title: 'Replace idler bearing',
        priority: 'critical',
        maintenanceType: 'inspection',
        dueAt,
        assetId: press.id,
      })
    );
    expect(workOrder).toMatchObject({
      title: 'Replace idler bearing',
      priority: 'critical',
      maintenanceType: 'inspection',
      dueAt,
      assetId: press.id,
      description: '',
    });
    const unclassified = await data(report({ title: 'Something else' }));
    expect(
      (
        await data(
          accept(unclassified, { maintenanceType: null, assetId: null })
        )
      ).workOrder
    ).toMatchObject({ maintenanceType: null, assetId: null });
  });

  it('declines with a required reason and closes the request', async () => {
    await join('technician');
    const request = await data(report({ title: 'Light flickers' }));
    await refused(decline(request, ''), 400, 'VALIDATION_ERROR');
    await refused(decline(request, '   '), 400, 'VALIDATION_ERROR');
    await refused(
      alice()(`/work-requests/${request.id}/decline`, { version: 1 }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(decline(request, 'x'.repeat(1001)), 400);
    const declined = await data(
      bob()(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'Facilities handle lighting',
      })
    );
    expect(declined).toMatchObject({
      status: 'declined',
      decisionNote: 'Facilities handle lighting',
      decidedBy: fixture.bob.id,
      decidedByName: 'bob',
      workOrderId: null,
      version: 2,
    });
    expect(
      (await events()).find((item) => item.event === 'work_request.declined')
        ?.metadata
    ).toEqual({ number: 'WR-000001' });
    await refused(accept(declined), 409, 'REQUEST_DECIDED');
    await refused(decline(declined, 'Again'), 409, 'REQUEST_DECIDED');
    expect((await data(alice()('/work-orders'))).total).toBe(0);
  });

  it('refuses stale versions so two triagers cannot both decide', async () => {
    const request = await data(report({ title: 'Hydraulic leak' }));
    await data(accept(request));
    const conflict = await refused(accept(request), 409, 'VERSION_CONFLICT');
    expect(conflict.message).toMatch(/Reload/);
    await refused(decline(request), 409, 'VERSION_CONFLICT');
    await refused(accept({ ...request, version: 3 }), 409, 'VERSION_CONFLICT');
    expect((await data(alice()('/work-orders'))).total).toBe(1);
  });

  it('leaves the request open when the work order cannot be opened', async () => {
    const request = await data(report({ title: 'Motor hot' }));
    const foreign = await machine('Bob motor', fixture.bob.cookie);
    await refused(accept(request, { assetId: foreign.id }), 404);
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      const insert = fixture.db.prepare(
        "INSERT INTO work_orders (id, user_id, title, description, priority, status, created_at, updated_at) VALUES (?, ?, 'Filler', '', 'low', 'completed', ?, ?)"
      );
      for (let index = 0; index < WORK_ORDER_LIMIT; index += 1)
        insert.run(randomUUID(), fixture.alice.id, stamp, stamp);
    });
    await refused(accept(request), 409, 'STORAGE_LIMIT');
    expect(await data(alice()('/work-requests/' + request.id))).toMatchObject({
      status: 'open',
      version: 1,
      workOrderId: null,
    });
    expect(
      (await events()).some((item) => item.event === 'work_request.accepted')
    ).toBe(false);
  });
});

describe('work request webhooks', () => {
  it('announces new requests with the reporter name and no email', async () => {
    const hook = await data(
      alice()('/account/webhooks', {
        name: 'Maintenance desk',
        url: 'https://hooks.example.com/requests',
        events: ['work_request.created', 'work_order.created'],
        password: PASSWORD,
      })
    );
    await join('viewer');
    const request = await data(
      report({ title: 'Guard loose', urgency: 'urgent' }, fixture.bob.cookie)
    );
    await refused(
      report({ title: 'Guard loose!' }, fixture.bob.cookie),
      409,
      'DUPLICATE_REQUEST'
    );
    await data(accept(request));
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(2);
    const bodies = sent.map((item) => JSON.parse(item.body));
    const body = (event: string) =>
      bodies.find((item) => item.event === event).data;
    expect(bodies.map((item) => item.event).sort()).toEqual([
      'work_order.created',
      'work_request.created',
    ]);
    expect(body('work_request.created').workRequest).toMatchObject({
      id: request.id,
      number: 'WR-000001',
      status: 'open',
      requestedBy: fixture.bob.id,
      requestedByName: 'bob',
    });
    expect(body('work_order.created').workOrder).toMatchObject({
      workRequestId: request.id,
      priority: 'high',
    });
    expect(sent.map((item) => item.body).join()).not.toContain('@example.test');
    expect(sent[0].url).toBe(hook.webhook.url);
  });
});
