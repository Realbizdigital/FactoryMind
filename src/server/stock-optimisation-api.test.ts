// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPTIMISATION_RATE } from './operations';
import {
  analyse,
  fixture,
  history,
  part,
  setupStockOptimisationFixture,
} from './stock-optimisation.fixtures';

setupStockOptimisationFixture();

describe('the stock optimisation API', () => {
  const PASSWORD = 'Test-only-password-2026';
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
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
    const error = (await value.json()).error;
    expect(error.code).toBe(code);
    return error;
  }
  const as = (cookie: string) => (path: string, body?: unknown) =>
    fixture.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      cookie,
      ...(body === undefined ? {} : { body }),
    });
  const alice = () => as(fixture.alice.cookie);
  const bob = () => as(fixture.bob.cookie);
  const withToken = (secret: string) => (path: string, body?: unknown) =>
    fixture.request(path, {
      cookie: '',
      origin: '',
      method: body === undefined ? 'GET' : 'POST',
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
    return minted.secret as string;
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
  /** A steadily used belt; returns the request that applies its recommendation. */
  async function belt() {
    const created = part({ sku: 'BELT', reorderPoint: 5 });
    history(created.id, [20, 22, 18, 21, 19, 20, 23, 17, 20, 21, 19, 20]);
    const report = await data(alice()('/inventory/optimisation'));
    const entry = report.items[0];
    return {
      id: created.id,
      report,
      body: {
        parameters: report.parameters,
        parts: [{ partId: entry.partId, version: entry.version }],
      },
    };
  }
  const path = '/inventory/optimisation';

  it('analyses with defaults and applies the reviewed recommendation', async () => {
    const { id, report, body } = await belt();
    expect(report).toMatchObject({
      parameters: {
        period: 'month',
        periods: 12,
        leadTimeDays: 14,
        serviceLevel: 0.95,
      },
      summary: { parts: 1, recommended: 1, changes: 1 },
      total: 1,
      limit: 50,
      offset: 0,
    });
    const weekly = await data(
      alice()(
        path +
          '?period=week&periods=26&leadTimeDays=21&serviceLevel=0.99&orderingCost=120&holdingRate=0.3&abc=A&changed=true&limit=10'
      )
    );
    expect(weekly.parameters).toMatchObject({
      period: 'week',
      periods: 26,
      leadTimeDays: 21,
      serviceLevel: 0.99,
      orderingCost: 120,
      holdingRate: 0.3,
    });
    const applied = await data(alice()(path + '/apply', body));
    expect(applied.changed[0].part).toMatchObject({
      id,
      reorderPoint: report.items[0].recommended.reorderPoint,
      reorderQuantity: report.items[0].recommended.reorderQuantity,
    });
    // The same review applied again carries a stale version.
    await refused(alice()(path + '/apply', body), 409, 'VERSION_CONFLICT');
  });

  it('validates the query and the body', async () => {
    const { body } = await belt();
    for (const query of [
      '?serviceLevel=0.5',
      '?serviceLevel=1',
      '?period=day',
      '?period=month&periods=37',
      '?periods=5',
      '?leadTimeDays=0',
      '?leadTimeDays=1.5',
      '?orderingCost=0',
      '?holdingRate=2',
      '?xyz=W',
      '?limit=101',
      '?part=BELT',
    ])
      await refused(alice()(path + query), 400, 'VALIDATION_ERROR');
    await refused(
      alice()(
        path + '?until=' + new Date(fixture.now() + 600000).toISOString()
      ),
      400,
      'INVALID_DATE_RANGE'
    );
    await refused(
      alice()(path + '/apply', { ...body, settings: ['reorderPoint', 'x'] }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(
      alice()(path + '/apply', {
        parameters: body.parameters,
        parts: Array.from({ length: 201 }, (_, index) => ({
          partId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          version: 1,
        })),
      }),
      400,
      'VALIDATION_ERROR'
    );
  });

  it('keeps accounts apart', async () => {
    const { body } = await belt();
    expect((await data(bob()(path))).items).toEqual([]);
    await refused(bob()(path + '/apply', body), 404, 'NOT_FOUND');
  });

  it('reads with inventory:read and applies only with inventory:write', async () => {
    const { body } = await belt();
    const reader = withToken(await token(['inventory:read']));
    expect((await data(reader(path))).items).toHaveLength(1);
    await refused(reader(path + '/apply', body), 403, 'INSUFFICIENT_SCOPE');
    const writer = withToken(await token(['inventory:write']));
    await refused(writer(path), 403, 'INSUFFICIENT_SCOPE');
    expect((await data(writer(path + '/apply', body))).changed).toHaveLength(1);
  });

  it('budgets analyses, but not applies', async () => {
    const { body } = await belt();
    // belt() analysed once; run the rest of the minute's budget directly.
    for (let index = 1; index < OPTIMISATION_RATE.maximum; index += 1)
      analyse();
    const limited = await alice()(path);
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await data(alice()(path + '/apply', body))).changed).toHaveLength(
      1
    );
    // Another workspace has its own budget, and the next minute a new one.
    expect((await data(bob()(path))).summary.parts).toBe(0);
    fixture.advance(60000);
    expect((await data(alice()(path))).summary.parts).toBe(1);
  });

  it('lets viewers read and technicians apply, attributed to the member', async () => {
    const { body } = await belt();
    await join('viewer');
    expect((await data(bob()(path))).items[0].sku).toBe('BELT');
    await refused(bob()(path + '/apply', body), 403, 'ROLE_FORBIDDEN');
    fixture.db
      .prepare('UPDATE workspace_members SET role = ? WHERE user_id = ?')
      .run('technician', fixture.bob.id);
    await data(bob()(path + '/apply', body));
    const audit = (await data(alice()('/audit?limit=10'))).items;
    expect(
      audit.find(
        (entry: { event: string }) =>
          entry.event === 'inventory.optimisation_applied'
      )
    ).toMatchObject({ actorId: fixture.bob.id, actorName: 'bob' });
  });
});
