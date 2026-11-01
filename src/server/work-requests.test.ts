// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import {
  configureWebhookDispatch,
  dispatchWebhooks,
  DUPLICATE_WINDOW_MS,
  OPEN_WORK_REQUEST_LIMIT,
  WORK_ORDER_LIMIT,
  WORK_REQUEST_LIMIT,
  WORK_REQUEST_RATE,
} from './operations';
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
type Request = { id: string; number: string; version: number };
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
  return error as { code: string; message: string; existingId?: string };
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
  return { id: minted.token.id as string, secret: minted.secret as string };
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
const machine = (name = 'Conveyor 3', cookie = fixture.alice.cookie) =>
  data(as(cookie)('/assets', { name, equipmentType: 'Conveyor' }));
const report = (body: Record<string, unknown>, cookie = fixture.alice.cookie) =>
  as(cookie)('/work-requests', body);
const accept = (request: Request, body: Record<string, unknown> = {}) =>
  alice()(`/work-requests/${request.id}/accept`, {
    version: request.version,
    ...body,
  });
const decline = (request: Request, reason: unknown = 'Not a fault') =>
  alice()(`/work-requests/${request.id}/decline`, {
    version: request.version,
    reason,
  });
const events = async () =>
  (await data(alice()('/audit?limit=100'))).items as {
    event: string;
    resourceId: string;
    metadata: Record<string, unknown>;
    actorId: string | null;
  }[];
/** Insert requests straight into the table, numbered from `from`. */
function insertRequests(count: number, from: number, status: string) {
  const stamp = new Date(fixture.now()).toISOString();
  transaction(fixture.db, () => {
    const insert = fixture.db.prepare(
      "INSERT INTO work_requests (id, user_id, number, asset_id, title, title_key, description, location, urgency, status, requested_by, requested_via, work_order_id, decision_note, decided_by, decided_at, created_at, updated_at) VALUES (?, ?, ?, NULL, 'Filler', ?, '', '', 'normal', ?, NULL, 'session', NULL, ?, NULL, ?, ?, ?)"
    );
    for (let index = 0; index < count; index += 1)
      insert.run(
        randomUUID(),
        fixture.alice.id,
        from + index,
        'filler ' + (from + index),
        status,
        status === 'declined' ? 'Filler' : '',
        status === 'open' ? null : stamp,
        stamp,
        stamp
      );
  });
}

describe('reporting problems', () => {
  it('lets the owner, a viewer and a token with requests:write report, recording who did', async () => {
    const conveyor = await machine();
    const own = await data(
      report({
        assetId: conveyor.id,
        title: 'Belt slipping',
        description: 'Stalls under load.',
        location: 'Packing hall, line 3',
        urgency: 'urgent',
      })
    );
    expect(own).toMatchObject({
      number: 'WR-000001',
      assetId: conveyor.id,
      title: 'Belt slipping',
      description: 'Stalls under load.',
      location: 'Packing hall, line 3',
      urgency: 'urgent',
      status: 'open',
      requestedBy: null,
      requestedByName: 'alice',
      requestedVia: 'session',
      apiTokenId: null,
      workOrderId: null,
      decisionNote: '',
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
      version: 1,
      createdAt: new Date(fixture.now()).toISOString(),
    });
    await join('viewer');
    const viewer = await data(
      report({ title: 'Guard loose' }, fixture.bob.cookie)
    );
    expect(viewer).toMatchObject({
      number: 'WR-000002',
      assetId: null,
      urgency: 'normal',
      requestedBy: fixture.bob.id,
      requestedByName: 'bob',
      requestedVia: 'session',
    });
    expect(JSON.stringify(viewer)).not.toContain('@example.test');
    const kiosk = await token(['requests:write']);
    const submitted = await data(
      withToken(kiosk.secret)('/work-requests', {
        title: 'Oil on the floor',
        urgency: 'low',
      })
    );
    expect(submitted).toMatchObject({
      number: 'WR-000003',
      requestedBy: null,
      requestedByName: 'alice',
      requestedVia: 'api_token',
      apiTokenId: kiosk.id,
    });
    const created = Object.fromEntries(
      (await events())
        .filter((item) => item.event === 'work_request.created')
        .map((item) => [item.resourceId, [item.metadata, item.actorId]])
    );
    expect(created).toEqual({
      [own.id]: [
        { number: 'WR-000001', urgency: 'urgent', via: 'session' },
        null,
      ],
      [viewer.id]: [
        { number: 'WR-000002', urgency: 'normal', via: 'session' },
        fixture.bob.id,
      ],
      [submitted.id]: [
        { number: 'WR-000003', urgency: 'low', via: 'api_token' },
        null,
      ],
    });
  });

  it('lets technicians report and read requests like work orders', async () => {
    await join('technician');
    const reported = await data(
      report({ title: 'Noisy gearbox' }, fixture.bob.cookie)
    );
    expect(reported.requestedBy).toBe(fixture.bob.id);
    expect((await data(bob()('/work-requests/' + reported.id))).title).toBe(
      'Noisy gearbox'
    );
  });

  it('validates the report and never takes the reporter from the body', async () => {
    const foreign = await machine('Bob press', fixture.bob.cookie);
    await refused(report({ title: '' }), 400, 'VALIDATION_ERROR');
    await refused(report({ title: 'x'.repeat(161) }), 400, 'VALIDATION_ERROR');
    await refused(
      report({ title: 'Leak', description: 'x'.repeat(2001) }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(
      report({ title: 'Leak', location: 'x'.repeat(151) }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(report({ title: 'Leak', urgency: 'critical' }), 400);
    for (const field of ['requestedBy', 'requestedVia', 'status', 'userId'])
      await refused(
        report({ title: 'Leak', [field]: fixture.bob.id }),
        400,
        'VALIDATION_ERROR'
      );
    await refused(report({ title: 'Leak', assetId: foreign.id }), 404);
    expect((await data(alice()('/work-requests'))).total).toBe(0);
  });

  it('answers a duplicate open report for the same asset with the existing request', async () => {
    const conveyor = await machine();
    const press = await machine('Press 4');
    const first = await data(
      report({ assetId: conveyor.id, title: 'Belt slipping' })
    );
    const error = await refused(
      report({ assetId: conveyor.id, title: '  BELT   slipping! ' }),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(error.existingId).toBe(first.id);
    expect(error.message).toContain('WR-000001');
    // Another asset, or no asset, is another problem.
    await data(report({ assetId: press.id, title: 'Belt slipping' }));
    const loose = await data(report({ title: 'Belt slipping' }));
    expect(
      (await refused(report({ title: 'belt-slipping' }), 409)).existingId
    ).toBe(loose.id);
    // Once the open request is a day old, or decided, a new report is accepted.
    fixture.db
      .prepare('UPDATE work_requests SET created_at = ? WHERE id = ?')
      .run(
        new Date(fixture.now() - DUPLICATE_WINDOW_MS - 1).toISOString(),
        first.id
      );
    const again = await data(
      report({ assetId: conveyor.id, title: 'Belt slipping' })
    );
    await data(decline(again, 'Same as WR-000001'));
    await data(report({ assetId: conveyor.id, title: 'Belt slipping' }));
    // Another account's open requests never count.
    const bobConveyor = await machine('Conveyor', fixture.bob.cookie);
    await data(
      report(
        { assetId: bobConveyor.id, title: 'Belt slipping' },
        fixture.bob.cookie
      )
    );
  });

  it('names the existing request only to callers who may read requests', async () => {
    const press = await machine('Press 4');
    const first = await data(
      report({
        assetId: press.id,
        title: 'Hydraulic leak',
        description: 'Under the ram',
      })
    );
    const kiosk = withToken((await token(['requests:write'])).secret);
    const duplicate = { assetId: press.id, title: 'HYDRAULIC  leak!' };
    const hidden = await refused(
      kiosk('/work-requests', duplicate),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(hidden).toEqual({
      code: 'DUPLICATE_REQUEST',
      message: 'This problem is already reported and waiting for triage.',
    });
    // A reporting token cannot read requests any other way either.
    await refused(kiosk('/work-requests/' + first.id), 403);
    const reader = withToken(
      (await token(['requests:write', 'work-orders:read'])).secret
    );
    expect(
      (await refused(reader('/work-requests', duplicate), 409)).existingId
    ).toBe(first.id);
    // Every workspace role reads requests, so members are told which one it is.
    await join('viewer');
    const shown = await refused(
      report(duplicate, fixture.bob.cookie),
      409,
      'DUPLICATE_REQUEST'
    );
    expect(shown).toMatchObject({ existingId: first.id });
    expect(shown.message).toContain('WR-000001');
  });
});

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

describe('access to work requests', () => {
  it('keeps viewers from accepting or declining', async () => {
    await join('viewer');
    const request = await data(
      report({ title: 'Guard loose' }, fixture.bob.cookie)
    );
    expect((await data(bob()('/work-requests'))).total).toBe(1);
    expect((await data(bob()('/work-requests/' + request.id))).id).toBe(
      request.id
    );
    await refused(
      bob()(`/work-requests/${request.id}/accept`, { version: 1 }),
      403,
      'ROLE_FORBIDDEN'
    );
    await refused(
      bob()(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'No',
      }),
      403,
      'ROLE_FORBIDDEN'
    );
    expect(await data(alice()('/work-requests/' + request.id))).toMatchObject({
      status: 'open',
      version: 1,
    });
  });

  it('requires requests:write to report and the work-order scopes to read and triage', async () => {
    const request = await data(report({ title: 'Valve stuck' }));
    const reporter = withToken((await token(['requests:write'])).secret);
    const reader = withToken((await token(['work-orders:read'])).secret);
    const planner = withToken(
      (await token(['work-orders:read', 'work-orders:write'])).secret
    );
    expect((await reporter('/work-requests')).status).toBe(403);
    expect((await reporter('/work-requests/' + request.id)).status).toBe(403);
    expect(
      (await reporter(`/work-requests/${request.id}/accept`, { version: 1 }))
        .status
    ).toBe(403);
    expect((await data(reader('/work-requests'))).total).toBe(1);
    await refused(reader('/work-requests', { title: 'No scope' }), 403);
    await refused(
      reader(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'x',
      }),
      403
    );
    await refused(planner('/work-requests', { title: 'No scope' }), 403);
    expect(
      (
        await data(
          planner(`/work-requests/${request.id}/accept`, { version: 1 })
        )
      ).workRequest
    ).toMatchObject({
      status: 'accepted',
      decidedBy: null,
      decidedByName: 'alice',
    });
  });

  it('keeps requests private to the workspace', async () => {
    const request = await data(report({ title: 'Pump cavitating' }));
    expect((await bob()('/work-requests/' + request.id)).status).toBe(404);
    await refused(
      bob()(`/work-requests/${request.id}/accept`, { version: 1 }),
      404
    );
    await refused(
      bob()(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'Not mine',
      }),
      404
    );
    expect((await data(bob()('/work-requests'))).total).toBe(0);
    const theirs = await data(
      report({ title: 'Pump cavitating' }, fixture.bob.cookie)
    );
    expect(theirs.number).toBe('WR-000001');
    await refused(alice()('/work-requests/not-an-id'), 400);
  });
});

describe('listing work requests', () => {
  it('filters by status, asset and urgency and sorts the triage queue', async () => {
    const conveyor = await machine();
    const low = await data(report({ title: 'Paint chipped', urgency: 'low' }));
    const urgent = await data(
      report({ assetId: conveyor.id, title: 'Belt torn', urgency: 'urgent' })
    );
    const normal = await data(report({ title: 'Door sticks' }));
    const later = await data(
      report({ assetId: conveyor.id, title: 'Sensor dirty', urgency: 'urgent' })
    );
    const declined = await data(
      report({ title: 'Wants a radio', urgency: 'low' })
    );
    await data(decline(declined, 'Not maintenance'));
    await data(accept(normal));
    const ids = async (query: string) =>
      (await data(alice()('/work-requests' + query))).items.map(
        (item: { id: string }) => item.id
      );
    expect(await ids('')).toEqual([
      declined.id,
      later.id,
      normal.id,
      urgent.id,
      low.id,
    ]);
    expect(await ids('?status=open&sort=triage')).toEqual([
      urgent.id,
      later.id,
      low.id,
    ]);
    expect(await ids('?status=decided')).toEqual([declined.id, normal.id]);
    expect(await ids('?status=declined')).toEqual([declined.id]);
    expect(await ids('?assetId=' + conveyor.id)).toEqual([later.id, urgent.id]);
    expect(await ids('?urgency=low&status=open')).toEqual([low.id]);
    const page = await data(alice()('/work-requests?limit=2&offset=1'));
    expect(page).toMatchObject({ total: 5, limit: 2, offset: 1 });
    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      later.id,
      normal.id,
    ]);
    await refused(alice()('/work-requests?status=closed'), 400);
    await refused(alice()('/work-requests?sort=oldest'), 400);
  });
});

describe('work request limits', () => {
  it('bounds open and total requests per account', async () => {
    insertRequests(OPEN_WORK_REQUEST_LIMIT, 1, 'open');
    await refused(report({ title: 'One more' }), 409, 'OPEN_REQUEST_LIMIT');
    fixture.db
      .prepare(
        "UPDATE work_requests SET status = 'declined', decision_note = 'Filler', decided_at = created_at WHERE user_id = ?"
      )
      .run(fixture.alice.id);
    expect((await data(report({ title: 'One more' }))).number).toBe(
      'WR-' + String(OPEN_WORK_REQUEST_LIMIT + 1).padStart(6, '0')
    );
    insertRequests(
      WORK_REQUEST_LIMIT - OPEN_WORK_REQUEST_LIMIT - 1,
      OPEN_WORK_REQUEST_LIMIT + 2,
      'declined'
    );
    await refused(report({ title: 'Too many' }), 409, 'STORAGE_LIMIT');
  });

  it('limits how often one person or token reports, counting refused reports', async () => {
    await join('viewer');
    for (let index = 0; index < WORK_REQUEST_RATE.maximum - 1; index += 1)
      await data(report({ title: 'Fault ' + index }, fixture.bob.cookie));
    await refused(
      report({ title: 'Fault 0' }, fixture.bob.cookie),
      409,
      'DUPLICATE_REQUEST'
    );
    const limited = await report({ title: 'Fault 99' }, fixture.bob.cookie);
    await refused(limited, 429, 'RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // The owner, and each token, has a budget of its own.
    await data(report({ title: 'Owner report' }));
    const kiosk = withToken((await token(['requests:write'])).secret);
    await data(kiosk('/work-requests', { title: 'Kiosk report' }));
    fixture.advance(WORK_REQUEST_RATE.windowMs);
    await data(
      fixture.request('/work-requests', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { title: 'Fault 99' },
      })
    );
  });

  it('enforces the decision invariants in the schema itself', async () => {
    const request = await data(report({ title: 'Seal weeping' }));
    const set = (sql: string, ...values: string[]) =>
      fixture.db.prepare(sql + ' WHERE id = ?').run(...values, request.id);
    expect(() =>
      set(
        "UPDATE work_requests SET status = 'declined', decided_at = created_at"
      )
    ).toThrow(/CHECK/);
    expect(() => set("UPDATE work_requests SET status = 'accepted'")).toThrow(
      /CHECK/
    );
    expect(() =>
      set('UPDATE work_requests SET decided_by = ?', fixture.alice.id)
    ).toThrow(/CHECK/);
    expect(() =>
      set("UPDATE work_requests SET requested_via = 'cookie'")
    ).toThrow(/CHECK/);
    const order = (await data(accept(request))).workOrder;
    const another = await data(report({ title: 'Seal weeping again' }));
    expect(() =>
      fixture.db
        .prepare(
          "UPDATE work_requests SET status = 'accepted', work_order_id = ?, decided_at = created_at WHERE id = ?"
        )
        .run(order.id, another.id)
    ).toThrow(/UNIQUE/);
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
