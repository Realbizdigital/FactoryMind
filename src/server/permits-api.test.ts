// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { configureWebhookDispatch } from './operations';

const PASSWORD = 'Test-only-password-2026';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  restore = configureWebhookDispatch({ automatic: false });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

const POINTS = [
  {
    energyType: 'electrical',
    location: 'MCC-3, bucket 12',
    method: 'Open the main breaker, fit a personal lock and tag',
    verification: 'Press start at the local station; the press does not move',
  },
  {
    energyType: 'gravity',
    location: 'Ram',
    method: 'Lower the ram onto the safety blocks',
    verification: 'The ram rests on both blocks',
  },
];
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
type Call = (
  path: string,
  body?: unknown,
  method?: string
) => Promise<Response>;
const as =
  (cookie: string): Call =>
  (path, body, method = body === undefined ? 'GET' : 'POST') =>
    fixture.request(path, {
      method,
      cookie,
      ...(body === undefined ? {} : { body }),
    });
const owner = () => as(fixture.alice.cookie);
const bob = () => as(fixture.bob.cookie);
async function token(scopes: string[], assetId?: string): Promise<Call> {
  const minted = await data(
    owner()('/auth/tokens', {
      name: scopes.join(' '),
      password: PASSWORD,
      scopes,
      expiresInDays: 1,
      ...(assetId ? { assetId } : {}),
    })
  );
  return (path, body, method = 'GET') =>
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
const setRole = (role: string) =>
  data(owner()('/account/team/members/' + fixture.bob.id, { role }, 'PATCH'));
/** A press with a procedure and an open order on it, in Alice's workspace. */
async function press(call = owner()) {
  const asset = await data(
    call('/assets', { name: 'Press 4', equipmentType: 'Press' })
  );
  const procedure = await data(
    call(
      `/assets/${asset.id}/isolation-procedure`,
      { points: POINTS, version: 0 },
      'PATCH'
    )
  );
  const order = await data(
    call('/work-orders', { title: 'Replace die', assetId: asset.id })
  );
  return { asset, procedure, order };
}
const step = (
  call: Call,
  permit: { id: string; version: number },
  position: number,
  name: string
) =>
  call(`/permits/${permit.id}/steps`, {
    position,
    step: name,
    by: 'Ana Ruiz',
    version: permit.version,
  });

describe('permits API', () => {
  it('runs a permit from issue to close around the work it covers', async () => {
    const { asset, procedure, order } = await press();
    expect(procedure).toMatchObject({ assetId: asset.id, version: 1 });
    expect(
      (await data(owner()(`/assets/${asset.id}/isolation-procedure`))).points
    ).toHaveLength(2);
    const issued = await fixture.request('/permits', {
      method: 'POST',
      body: { workOrderId: order.id, note: 'Night shift' },
    });
    expect(issued.status).toBe(201);
    let permit = (await issued.json()).data;
    expect(permit).toMatchObject({
      number: 'PTW-000001',
      status: 'issued',
      note: 'Night shift',
      isolations: [{ position: 1 }, { position: 2 }],
    });
    for (const [position, name] of [
      [1, 'applied'],
      [1, 'verified'],
      [2, 'applied'],
      [2, 'verified'],
    ] as const) {
      const response = await step(owner(), permit, position, name);
      expect(response.status).toBe(201);
      permit = (await response.json()).data;
    }
    expect(permit).toMatchObject({ isolated: true, version: 5 });
    const running = await data(
      owner()(
        '/work-orders/' + order.id,
        { status: 'in_progress', version: order.version },
        'PATCH'
      )
    );
    expect(running.isolation.permit).toMatchObject({
      number: 'PTW-000001',
      isolated: true,
    });
    await refused(
      owner()(
        '/work-orders/' + order.id,
        { status: 'completed', version: running.version },
        'PATCH'
      ),
      409,
      'PERMIT_OPEN'
    );
    permit = await data(step(owner(), permit, 2, 'removed'));
    permit = await data(step(owner(), permit, 1, 'removed'));
    const closed = await fixture.request(`/permits/${permit.id}/close`, {
      method: 'POST',
      body: { version: permit.version },
    });
    expect(closed.status).toBe(200);
    expect((await closed.json()).data).toMatchObject({
      status: 'closed',
      restored: true,
    });
    expect(
      (
        await data(
          owner()(
            '/work-orders/' + order.id,
            { status: 'completed', version: running.version },
            'PATCH'
          )
        )
      ).status
    ).toBe('completed');
    expect(await data(owner()('/permits/' + permit.id))).toMatchObject({
      status: 'closed',
      isolations: [
        { removed: { by: 'Ana Ruiz', recordedBy: 'alice' } },
        { removed: { by: 'Ana Ruiz' } },
      ],
    });
    expect(
      (await data(owner()(`/permits?workOrderId=${order.id}&status=closed`)))
        .total
    ).toBe(1);
  });

  it('lets planners keep procedures and permits, and technicians record the isolation', async () => {
    await invite('planner');
    const { asset, order } = await press(bob());
    const permit = await data(bob()('/permits', { workOrderId: order.id }));
    expect(permit.issuedByName).toBe('bob');
    await setRole('technician');
    const applied = await data(step(bob(), permit, 1, 'applied'));
    expect(applied.isolations[0].applied.recordedBy).toBe('bob');
    await refused(
      bob()('/permits', { workOrderId: order.id }),
      403,
      'ROLE_FORBIDDEN'
    );
    await refused(
      bob()(`/permits/${permit.id}/close`, { version: applied.version }),
      403,
      'ROLE_FORBIDDEN'
    );
    await refused(
      bob()(
        `/assets/${asset.id}/isolation-procedure`,
        { points: [], version: 1 },
        'PATCH'
      ),
      403,
      'ROLE_FORBIDDEN'
    );
    await setRole('viewer');
    expect((await data(bob()('/permits'))).total).toBe(1);
    expect(
      (await data(bob()(`/assets/${asset.id}/isolation-procedure`))).version
    ).toBe(1);
    await refused(step(bob(), applied, 1, 'verified'), 403, 'ROLE_FORBIDDEN');
    expect(
      fixture.db
        .prepare(
          "SELECT event, actor_id FROM audit_events WHERE user_id = ? AND (event LIKE 'permit.%' OR event LIKE 'isolation_%') ORDER BY seq"
        )
        .all(fixture.alice.id)
        .map((row) => ({ ...row }))
    ).toEqual([
      { event: 'isolation_procedure.updated', actor_id: fixture.bob.id },
      { event: 'permit.issued', actor_id: fixture.bob.id },
      { event: 'permit.isolation_applied', actor_id: fixture.bob.id },
    ]);
  });

  it('reads with work-orders:read and assets:read, and writes with the scope of each step', async () => {
    const { asset, order } = await press();
    const reader = await token(['work-orders:read', 'assets:read']);
    const planner = await token(['assets:write']);
    const technician = await token(['work-orders:write']);
    const bound = await token(['assets:read'], asset.id);
    const permit = await data(
      planner('/permits', { workOrderId: order.id }, 'POST')
    );
    expect((await data(reader('/permits/' + permit.id))).number).toBe(
      'PTW-000001'
    );
    expect(
      (await data(bound(`/assets/${asset.id}/isolation-procedure`))).points
    ).toHaveLength(2);
    const other = await data(
      owner()('/assets', { name: 'Lathe 2', equipmentType: 'Lathe' })
    );
    await refused(bound(`/assets/${other.id}/isolation-procedure`), 404);
    await refused(
      reader('/permits', { workOrderId: order.id }, 'POST'),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(
      planner(
        `/permits/${permit.id}/steps`,
        { position: 1, step: 'applied', by: 'Ana', version: 1 },
        'POST'
      ),
      403,
      'INSUFFICIENT_SCOPE'
    );
    const applied = await data(
      technician(
        `/permits/${permit.id}/steps`,
        { position: 1, step: 'applied', by: 'Ana', version: 1 },
        'POST'
      )
    );
    await refused(
      technician(`/permits/${permit.id}/close`, { version: 2 }, 'POST'),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(
      planner(`/permits/${permit.id}/close`, { version: 2 }, 'POST'),
      409,
      'ISOLATION_APPLIED'
    );
    expect(applied.version).toBe(2);
    await refused(technician('/permits'), 403, 'INSUFFICIENT_SCOPE');
  });

  it('ends a permit by cancelling its work only with the authority and restoration closing needs', async () => {
    await invite('technician');
    const { asset, order } = await press();
    let permit = await data(owner()('/permits', { workOrderId: order.id }));
    permit = await data(step(bob(), permit, 1, 'applied'));
    const cancel = (call: Call) =>
      call(
        '/work-orders/' + order.id,
        { status: 'cancelled', version: order.version },
        'PATCH'
      );
    // Neither a technician nor the owner can end it while an isolation is applied.
    await refused(cancel(bob()), 409, 'ISOLATION_APPLIED');
    await refused(cancel(owner()), 409, 'ISOLATION_APPLIED');
    permit = await data(step(bob(), permit, 1, 'removed'));
    // With every isolation removed, ending it still takes the authority to close it.
    await refused(cancel(bob()), 403, 'PERMIT_AUTHORITY');
    const technician = await token(['work-orders:write']);
    await refused(cancel(technician), 403, 'PERMIT_AUTHORITY');
    const inForce = await data(owner()('/permits/' + permit.id));
    expect(inForce).toMatchObject({ status: 'issued', version: 3 });
    await refused(
      owner()(
        `/assets/${asset.id}/isolation-procedure`,
        { points: [], version: 1 },
        'PATCH'
      ),
      409,
      'PERMIT_OPEN'
    );
    // Work without a permit in force is cancelled as before.
    const other = await data(
      owner()('/work-orders', { title: 'Lubricate', assetId: asset.id })
    );
    await data(
      bob()(
        '/work-orders/' + other.id,
        { status: 'cancelled', version: other.version },
        'PATCH'
      )
    );
    await setRole('planner');
    expect((await data(cancel(bob()))).isolation.permit).toMatchObject({
      status: 'cancelled',
      restored: true,
    });
  });

  it('validates paths, bodies and filters', async () => {
    const { asset, order } = await press();
    const permit = await data(owner()('/permits', { workOrderId: order.id }));
    for (const path of [
      '/permits/not-a-uuid',
      '/assets/not-a-uuid/isolation-procedure',
      '/permits?status=open',
      '/permits?workOrderId=1',
      '/permits?limit=101',
      '/permits?sort=newest',
    ])
      await refused(owner()(path), 400, 'VALIDATION_ERROR');
    for (const body of [
      {},
      { workOrderId: 'nope' },
      { workOrderId: order.id, note: 'x'.repeat(1001) },
      { workOrderId: order.id, assetId: asset.id },
    ])
      await refused(owner()('/permits', body), 400, 'VALIDATION_ERROR');
    for (const body of [
      { position: 1, step: 'applied', by: 'Ana' },
      { position: 31, step: 'applied', by: 'Ana', version: 1 },
      { position: 1, step: 'unlocked', by: 'Ana', version: 1 },
      { position: 1, step: 'applied', by: '', version: 1 },
      { position: 1, step: 'applied', by: 'Ana', version: 1, at: 'now' },
    ])
      await refused(
        owner()(`/permits/${permit.id}/steps`, body),
        400,
        'VALIDATION_ERROR'
      );
    for (const body of [
      { points: POINTS },
      { points: [{ ...POINTS[0], energyType: 'steam' }], version: 1 },
      { points: Array(31).fill(POINTS[0]), version: 1 },
    ])
      await refused(
        owner()(`/assets/${asset.id}/isolation-procedure`, body, 'PATCH'),
        400,
        'VALIDATION_ERROR'
      );
    await refused(
      owner()(`/permits/${permit.id}/close`, { version: 0 }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(owner()('/permits/' + permit.id, {}, 'PATCH'), 405);
    await refused(owner()(`/permits/${permit.id}/steps`), 405);
  });

  it("keeps each workspace's procedures and permits to itself", async () => {
    const { asset, order } = await press();
    const permit = await data(owner()('/permits', { workOrderId: order.id }));
    for (const [path, body, method] of [
      ['/permits/' + permit.id, undefined, 'GET'],
      [`/assets/${asset.id}/isolation-procedure`, undefined, 'GET'],
      [
        `/assets/${asset.id}/isolation-procedure`,
        { points: [], version: 1 },
        'PATCH',
      ],
      ['/permits', { workOrderId: order.id }, 'POST'],
      [
        `/permits/${permit.id}/steps`,
        { position: 1, step: 'applied', by: 'Bob', version: 1 },
        'POST',
      ],
      [`/permits/${permit.id}/close`, { version: 1 }, 'POST'],
    ] as const)
      await refused(bob()(path, body, method), 404, 'NOT_FOUND');
    expect((await data(bob()('/permits'))).total).toBe(0);
    expect((await data(owner()('/permits/' + permit.id))).version).toBe(1);
  });

  it('refuses stale versions and steps out of order', async () => {
    const { asset, order } = await press();
    const permit = await data(owner()('/permits', { workOrderId: order.id }));
    await refused(
      step(owner(), permit, 2, 'applied'),
      409,
      'ISOLATION_SEQUENCE'
    );
    const applied = await data(step(owner(), permit, 1, 'applied'));
    // A retry of the same step carries the old version.
    await refused(step(owner(), permit, 1, 'applied'), 409, 'VERSION_CONFLICT');
    await refused(
      owner()(`/permits/${permit.id}/close`, { version: permit.version }),
      409,
      'VERSION_CONFLICT'
    );
    await refused(
      owner()(
        `/assets/${asset.id}/isolation-procedure`,
        { points: POINTS, version: 1 },
        'PATCH'
      ),
      409,
      'PERMIT_OPEN'
    );
    await refused(
      owner()(
        `/assets/${asset.id}/isolation-procedure`,
        { points: POINTS, version: 0 },
        'PATCH'
      ),
      409,
      'VERSION_CONFLICT'
    );
    await refused(
      owner()('/permits', { workOrderId: order.id }),
      409,
      'PERMIT_OPEN'
    );
    expect(applied.isolations[0].applied).not.toBeNull();
  });
});
