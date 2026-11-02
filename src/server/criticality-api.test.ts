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
const scores = {
  safety: 4,
  environment: 2,
  production: 5,
  cost: 3,
  likelihood: 4,
};
const register = (name: string, call = owner()) =>
  data(call('/assets', { name, equipmentType: 'Pump' }));
const assess = (
  call: Call,
  asset: { id: string },
  body: Record<string, unknown> = {}
) =>
  call(
    `/assets/${asset.id}/criticality`,
    { ...scores, version: 0, ...body },
    'PATCH'
  );

describe('criticality API', () => {
  it('assesses an asset, reports it on the asset and in the risk matrix', async () => {
    const pump = await register('Feed pump');
    const assessed = await data(
      assess(owner(), pump, { note: 'Loss of feed trips the boiler' })
    );
    expect(assessed).toMatchObject({
      assetId: pump.id,
      consequence: 5,
      riskScore: 20,
      riskClass: 'A',
      defaultPriority: 'high',
      note: 'Loss of feed trips the boiler',
      assessedByName: 'alice',
      version: 1,
    });
    expect((await data(owner()('/assets/' + pump.id))).criticality).toEqual(
      assessed
    );
    const again = await data(
      assess(owner(), pump, { likelihood: 1, version: 1 })
    );
    expect(again).toMatchObject({ riskScore: 5, riskClass: 'C', version: 2 });
    const report = await data(owner()('/reports/criticality'));
    expect(
      report.matrix.find(
        (cell: { likelihood: number; consequence: number }) =>
          cell.likelihood === 1 && cell.consequence === 5
      )
    ).toMatchObject({ riskClass: 'C', assets: 1 });
    expect(report.classes[2]).toMatchObject({
      riskClass: 'C',
      assets: 1,
      items: [{ assetId: pump.id, riskScore: 5 }],
    });
  });

  it('refuses invalid scores, stale versions and other workspaces', async () => {
    const pump = await register('Feed pump');
    for (const body of [
      { safety: 6 },
      { likelihood: 0 },
      { cost: 2.5 },
      { riskClass: 'A' },
      { note: 'x'.repeat(1001) },
    ])
      await refused(assess(owner(), pump, body), 400, 'VALIDATION_ERROR');
    await refused(
      owner()(
        `/assets/${pump.id}/criticality`,
        { safety: 3, version: 0 },
        'PATCH'
      ),
      400,
      'VALIDATION_ERROR'
    );
    await data(assess(owner(), pump));
    await refused(assess(owner(), pump), 409, 'VERSION_CONFLICT');
    // Bob cannot assess Alice's asset, and his report holds only his own.
    await refused(assess(bob(), pump, { version: 1 }), 404, 'NOT_FOUND');
    const report = await data(bob()('/reports/criticality'));
    expect(
      report.classes.map((group: { assets: number }) => group.assets)
    ).toEqual([0, 0, 0]);
    expect(report.unassessed.assets).toBe(0);
  });

  it('lets planners assess and every role read', async () => {
    const pump = await register('Feed pump');
    await invite('technician');
    await refused(assess(bob(), pump), 403, 'ROLE_FORBIDDEN');
    expect((await data(bob()('/reports/criticality'))).unassessed.assets).toBe(
      1
    );
    await data(
      owner()(
        '/account/team/members/' + fixture.bob.id,
        { role: 'planner' },
        'PATCH'
      )
    );
    expect(await data(assess(bob(), pump))).toMatchObject({
      assessedByName: 'bob',
      version: 1,
    });
    const event = fixture.db
      .prepare(
        "SELECT actor_id FROM audit_events WHERE user_id = ? AND event = 'asset_criticality.assessed'"
      )
      .get(fixture.alice.id);
    expect(event?.actor_id).toBe(fixture.bob.id);
  });

  it('takes the scopes of the asset record from API tokens', async () => {
    const pump = await register('Feed pump');
    const reader = await token(['assets:read']);
    await refused(assess(reader, pump), 403, 'INSUFFICIENT_SCOPE');
    expect((await data(reader('/reports/criticality'))).unassessed.assets).toBe(
      1
    );
    const writer = await token(['assets:write']);
    await data(assess(writer, pump));
    // A token bound to one asset sees its class but never the whole workspace's.
    const bound = await token(['assets:read'], pump.id);
    await refused(bound('/reports/criticality'), 404);
    expect((await data(bound('/assets?riskClass=A'))).items).toEqual([
      expect.objectContaining({ id: pump.id }),
    ]);
    expect(await data(bound('/assets?riskClass=B'))).toMatchObject({
      items: [],
      total: 0,
    });
  });

  it('filters assets, work and failures by class', async () => {
    const pump = await register('Feed pump');
    const fan = await register('Roof fan');
    await data(assess(owner(), pump));
    await data(
      assess(owner(), fan, { safety: 1, production: 2, cost: 1, likelihood: 2 })
    );
    expect(
      (await data(owner()('/assets?riskClass=A'))).items.map(
        (item: { name: string }) => item.name
      )
    ).toEqual(['Feed pump']);
    await refused(owner()('/assets?riskClass=D'), 400, 'VALIDATION_ERROR');
    const repair = (asset: { id: string }) =>
      data(
        owner()('/work-orders', {
          title: 'Bearing noise',
          assetId: asset.id,
          maintenanceType: 'corrective',
          problemCode: 'NOISE',
        })
      );
    const onPump = await repair(pump);
    const onFan = await repair(fan);
    expect([onPump.assetRiskClass, onFan.assetRiskClass]).toEqual(['A', 'C']);
    expect([onPump.priority, onFan.priority]).toEqual(['high', 'low']);
    const listed = await data(owner()('/work-orders?riskClass=C'));
    expect(listed.items.map((item: { id: string }) => item.id)).toEqual([
      onFan.id,
    ]);
    for (const order of [onPump, onFan]) {
      const started = await data(
        owner()(
          '/work-orders/' + order.id,
          { status: 'in_progress', version: order.version },
          'PATCH'
        )
      );
      await data(
        owner()(
          '/work-orders/' + order.id,
          { status: 'completed', version: started.version },
          'PATCH'
        )
      );
    }
    const pareto = await data(
      owner()('/reliability/pareto?by=asset&riskClass=A')
    );
    expect(pareto.totals.failures).toBe(1);
    expect(pareto.rows).toEqual([
      expect.objectContaining({ key: pump.id, label: 'Feed pump' }),
    ]);
    expect(
      (await data(owner()('/reliability/pareto?riskClass=B'))).totals.failures
    ).toBe(0);
  });
});
