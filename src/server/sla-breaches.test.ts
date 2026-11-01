// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import {
  configureWebhookDispatch,
  dispatchWebhooks,
  nextSlaDue,
  patchSlaTarget,
  recordSlaBreaches,
  sweepSlaBreaches,
} from './operations';
import type { WebhookRequest } from './webhook-transport';

const HOUR = 3600000;
const PASSWORD = 'Test-only-password-2026';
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

type Clock = { dueAt: string; breachedAt: string | null };
type Order = {
  id: string;
  version: number;
  sla: { response: Clock; resolution: Clock };
};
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
function targets(
  owner: string,
  priority: 'critical' | 'high' | 'medium' | 'low',
  responseHours: number | null,
  resolutionHours: number | null
) {
  patchSlaTarget(
    fixture.db,
    owner,
    priority,
    { responseHours, resolutionHours, version: 0 },
    fixture.now()
  );
}
const open = (body: Record<string, unknown>, as = alice()): Promise<Order> =>
  data(as('/work-orders', { title: 'Pump leaking', ...body }));
const read = (order: { id: string }, as = alice()) =>
  data(as('/work-orders/' + order.id));
async function patch(
  order: { id: string },
  changes: Record<string, unknown>,
  as = alice()
) {
  const current = await read(order, as);
  return data(
    as(
      '/work-orders/' + order.id,
      { ...changes, version: current.version },
      'PATCH'
    )
  );
}
/** Audit events of `owner` about work orders, oldest first. */
const trail = (owner = fixture.alice.id) =>
  fixture.db
    .prepare(
      "SELECT event, resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event LIKE 'work_order.%' ORDER BY seq"
    )
    .all(owner)
    .map((row) => ({
      event: String(row.event),
      resourceId: String(row.resource_id),
      metadata: JSON.parse(String(row.metadata_json)),
      actorId: row.actor_id,
    }));
const breaches = (owner = fixture.alice.id) =>
  trail(owner).filter((item) => item.event === 'work_order.sla_breached');

describe('recording breaches', () => {
  it('records a breach once, when the orders are next read, under no one', async () => {
    targets(fixture.alice.id, 'critical', 1, 4);
    const order = await open({ priority: 'critical' });
    const invitation = await data(
      alice()('/account/team/invitations', {
        role: 'viewer',
        expiresInDays: 3,
      })
    );
    await data(bob()('/account/memberships/accept', { code: invitation.code }));
    await data(
      bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
    fixture.advance(HOUR);
    await read(order, bob());
    expect(breaches()).toEqual([]);
    fixture.advance(1);
    // A viewer looking at the order finds the breach; the record is not theirs.
    const seen = await read(order, bob());
    expect(seen.sla.response).toMatchObject({
      state: 'breached',
      breachedAt: order.sla.response.dueAt,
    });
    expect(seen.version).toBe(1);
    expect(breaches()).toEqual([
      {
        event: 'work_order.sla_breached',
        resourceId: order.id,
        metadata: { target: 'response', dueAt: order.sla.response.dueAt },
        actorId: null,
      },
    ]);
    for (const path of ['/work-orders', '/work-orders/' + order.id, '/my-work'])
      await data(alice()(path));
    await data(bob()('/account/workspace'));
    transaction(fixture.db, () =>
      expect(
        recordSlaBreaches(fixture.db, fixture.now()) +
          recordSlaBreaches(fixture.db, fixture.now(), {
            orderId: order.id,
          })
      ).toBe(0)
    );
    expect(breaches()).toHaveLength(1);
    expect(
      fixture.db
        .prepare(
          'SELECT sla_response_breached_at FROM work_orders WHERE id = ?'
        )
        .get(order.id)!.sla_response_breached_at
    ).toBe(order.sla.response.dueAt);
  });

  it('records work started or completed late before the change itself', async () => {
    targets(fixture.alice.id, 'high', 2, 4);
    const order = await open({ priority: 'high' });
    fixture.advance(3 * HOUR);
    // No read in between: the change itself finds the breach.
    expect(
      (await patch(order, { status: 'in_progress' })).sla.response
    ).toMatchObject({
      state: 'breached',
      stoppedAt: new Date(fixture.now()).toISOString(),
    });
    fixture.advance(2 * HOUR);
    await patch(order, { status: 'completed' });
    expect(
      trail()
        .map((item) => [item.event, item.metadata.target])
        .slice(1)
    ).toEqual([
      ['work_order.sla_breached', 'response'],
      ['work_order.updated', undefined],
      ['work_order.sla_breached', 'resolution'],
      ['work_order.updated', undefined],
      ['work_order.completed', undefined],
    ]);
  });

  it('records a breach in the change that leaves a clock past its due time', async () => {
    targets(fixture.alice.id, 'critical', 1, 4);
    targets(fixture.alice.id, 'medium', 8, 48);
    const order = await open({ priority: 'medium' });
    fixture.advance(2 * HOUR);
    const raised = await patch(order, { priority: 'critical' });
    expect(raised.sla.response).toMatchObject({
      targetHours: 1,
      state: 'breached',
    });
    expect(breaches().map((item) => item.metadata)).toEqual([
      { target: 'response', dueAt: raised.sla.response.breachedAt },
    ]);
  });

  it('never fires a breach again or takes it back', async () => {
    targets(fixture.alice.id, 'critical', 1, 4);
    targets(fixture.alice.id, 'low', 24, 72);
    const order = await open({ priority: 'critical' });
    fixture.advance(2 * HOUR);
    await read(order);
    const dueAt = order.sla.response.dueAt;
    // Lowering the priority, loosening the target, cancelling and reopening the order...
    await patch(order, { priority: 'low' });
    patchSlaTarget(
      fixture.db,
      fixture.alice.id,
      'critical',
      { responseHours: 2, resolutionHours: 8, version: 1 },
      fixture.now()
    );
    await patch(order, { status: 'cancelled' });
    const reopened = await patch(order, { status: 'open' });
    await patch(order, { status: 'in_progress' });
    // ...leaves the one breach on record.
    expect(reopened.sla.response).toMatchObject({
      targetHours: 1,
      state: 'breached',
      breachedAt: dueAt,
    });
    expect(breaches().map((item) => item.metadata.target)).toEqual([
      'response',
    ]);
  });

  it('leaves cancelled work alone until it is reopened', async () => {
    targets(fixture.alice.id, 'high', 1, 2);
    const order = await open({ priority: 'high' });
    await patch(order, { status: 'cancelled' });
    fixture.advance(3 * HOUR);
    await data(alice()('/work-orders'));
    expect(breaches()).toEqual([]);
    await patch(order, { status: 'open' });
    expect(breaches().map((item) => item.metadata.target)).toEqual([
      'response',
      'resolution',
    ]);
  });

  it("records only the reading workspace's breaches", async () => {
    targets(fixture.alice.id, 'high', 2, 8);
    targets(fixture.bob.id, 'high', 2, 8);
    const mine = await open({ priority: 'high' });
    const theirs = await open({ priority: 'high' }, bob());
    fixture.advance(3 * HOUR);
    await data(bob()('/work-orders'));
    expect(breaches(fixture.bob.id).map((item) => item.resourceId)).toEqual([
      theirs.id,
    ]);
    expect(breaches()).toEqual([]);
    const refused = await bob()('/work-orders/' + mine.id);
    expect(refused.status).toBe(404);
    expect(breaches()).toEqual([]);
    await data(alice()('/my-work'));
    expect(breaches().map((item) => item.resourceId)).toEqual([mine.id]);
  });

  it('records at most a batch of breaches of each kind per call', async () => {
    targets(fixture.alice.id, 'low', null, 24);
    for (const title of ['First', 'Second', 'Third'])
      await open({ priority: 'low', title });
    fixture.advance(25 * HOUR);
    const run = () =>
      transaction(fixture.db, () =>
        recordSlaBreaches(
          fixture.db,
          fixture.now(),
          { userId: fixture.alice.id },
          2
        )
      );
    expect([run(), run(), run()]).toEqual([2, 1, 0]);
    expect(breaches()).toHaveLength(3);
  });
});

describe('breach webhooks', () => {
  it('announces each missed target once, with the order and the target', async () => {
    targets(fixture.alice.id, 'critical', 1, 4);
    await data(
      alice()('/account/webhooks', {
        name: 'Escalations',
        url: 'https://hooks.example.com/sla',
        events: ['work_order.sla_breached'],
        password: PASSWORD,
      })
    );
    const order = await open({ priority: 'critical', title: 'Boiler trip' });
    fixture.advance(5 * HOUR);
    await data(alice()('/work-orders'));
    await data(alice()('/work-orders'));
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(2);
    // Both deliveries fall due together, so they may go out in either order.
    const bodies = sent
      .map((item) => JSON.parse(item.body))
      .sort((a, b) => a.data.breach.dueAt.localeCompare(b.data.breach.dueAt));
    expect(bodies.map((body) => [body.event, body.data.breach])).toEqual([
      [
        'work_order.sla_breached',
        { target: 'response', dueAt: order.sla.response.dueAt },
      ],
      [
        'work_order.sla_breached',
        { target: 'resolution', dueAt: order.sla.resolution.dueAt },
      ],
    ]);
    for (const body of bodies)
      expect(body.data.workOrder).toMatchObject({
        id: order.id,
        title: 'Boiler trip',
        sla: {
          response: { state: 'breached' },
          resolution: { state: 'breached' },
        },
      });
    expect(sent[0].headers['X-FactoryMind-Event']).toBe(
      'work_order.sla_breached'
    );
    await data(alice()('/work-orders/' + order.id));
    expect(await dispatchWebhooks(fixture.db, fixture.now())).toBe(0);
  });
});

describe('background sweep', () => {
  it("records every account's overdue clocks, earliest first, and finds the next one", async () => {
    targets(fixture.alice.id, 'critical', 1, 4);
    targets(fixture.bob.id, 'high', 2, 8);
    const opened = fixture.now();
    const late = await open({ priority: 'critical', title: 'Late' });
    const started = await open({ priority: 'critical', title: 'Started' });
    const dropped = await open({ priority: 'critical', title: 'Dropped' });
    const theirs = await open({ priority: 'high' }, bob());
    await patch(started, { status: 'in_progress' });
    await patch(dropped, { status: 'cancelled' });
    expect(nextSlaDue(fixture.db)).toBe(opened + HOUR);
    expect(sweepSlaBreaches(fixture.db, opened + HOUR)).toBe(0);
    expect(sweepSlaBreaches(fixture.db, opened + 3 * HOUR)).toBe(2);
    expect(breaches().map((item) => [item.resourceId, item.metadata])).toEqual([
      [late.id, { target: 'response', dueAt: late.sla.response.dueAt }],
    ]);
    expect(
      breaches(fixture.bob.id).map((item) => [item.resourceId, item.actorId])
    ).toEqual([[theirs.id, null]]);
    // The started and the late order's resolution clocks are the next to fall due.
    expect(nextSlaDue(fixture.db)).toBe(opened + 4 * HOUR);
    expect(sweepSlaBreaches(fixture.db, opened + 3 * HOUR)).toBe(0);
    expect(sweepSlaBreaches(fixture.db, opened + 9 * HOUR)).toBe(3);
    expect(nextSlaDue(fixture.db)).toBeNull();
    expect(
      breaches()
        .map((item) => item.resourceId)
        .sort()
    ).toEqual([late.id, late.id, started.id].sort());
  });

  it('wakes when a clock falls due and announces the breach without any read', async () => {
    targets(fixture.alice.id, 'critical', 0.25, 4);
    await data(
      alice()('/account/webhooks', {
        name: 'Escalations',
        url: 'https://hooks.example.com/sla',
        events: ['work_order.sla_breached'],
        password: PASSWORD,
      })
    );
    const due = fixture.now() + 0.25 * HOUR;
    // The dispatcher runs on the system clock: hold it just before the due time.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(due - 20);
      restore();
      restore = configureWebhookDispatch({
        automatic: true,
        transport: async (request) => {
          sent.push(request);
          return { status: 204 };
        },
      });
      const order = await open({ priority: 'critical', title: 'Gas alarm' });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(breaches()).toEqual([]);
      vi.setSystemTime(due + 1);
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
      expect(JSON.parse(sent[0].body)).toMatchObject({
        event: 'work_order.sla_breached',
        data: {
          workOrder: { id: order.id },
          breach: { target: 'response', dueAt: new Date(due).toISOString() },
        },
      });
      expect(breaches()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
