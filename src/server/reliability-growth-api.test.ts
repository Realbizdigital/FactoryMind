// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { growthFiltersSchema } from './contracts';
import { reliabilityGrowth } from './operations';
import {
  asset,
  fixture,
  HOUR,
  iso,
  order,
  setupReliabilityGrowthFixture,
  window,
} from './reliability-growth.fixtures';

setupReliabilityGrowthFixture();

describe('GET /reliability/growth', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  const get = (query: string, cookie?: string) =>
    fixture.request('/reliability/growth?' + query, { cookie });
  /** A pump that failed at 100, 350, 680 and 1280 hours. */
  function pump(userId = '') {
    const id = asset('Pump', 'Pump', 0, userId);
    for (const hours of [100, 350, 680, 1280]) order(id, 'corrective', hours);
    return id;
  }

  it('answers the analysis with the documented defaults', async () => {
    const id = pump();
    const query = new URLSearchParams({ assetId: id, ...window(2000) });
    const report = await data(get(query.toString()));
    expect(report).toEqual(
      reliabilityGrowth(
        fixture.db,
        fixture.alice.id,
        growthFiltersSchema.parse(Object.fromEntries(query)),
        fixture.now()
      )
    );
    expect(report).toMatchObject({
      status: 'fitted',
      confidence: 0.9,
      data: { failures: 4, operatingHours: 2000 },
      projection: { days: 30, operatingHours: 720 },
    });
    const tuned = await data(
      get(`${query}&confidence=0.99&horizonDays=366&problemCode=LEAK`)
    );
    expect(tuned).toMatchObject({
      confidence: 0.99,
      scope: { problemCode: 'LEAK' },
      data: { failures: 0 },
      status: 'insufficient-data',
    });
    // The whole workspace is the default scope.
    expect((await data(get(''))).scope).toEqual({
      assetId: null,
      equipmentType: null,
      problemCode: null,
      assets: 1,
    });
  });

  it('validates the scope, window, confidence and horizon', async () => {
    const id = pump();
    for (const query of [
      `assetId=${id}&equipmentType=Pump`,
      'equipmentType=',
      'assetId=not-a-uuid',
      'problemCode=a',
      'confidence=0.85',
      'confidence=90',
      'horizonDays=0',
      'horizonDays=367',
      'horizonDays=1.5',
      'horizonDays=x',
      'since=yesterday',
      'ages=100',
      'unknown=1',
    ]) {
      const response = await get(query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code, query).toBe(
        'VALIDATION_ERROR'
      );
    }
    const backwards = await get(
      `since=${iso(fixture.now())}&until=${iso(fixture.now() - HOUR)}`
    );
    expect(backwards.status).toBe(400);
    expect((await backwards.json()).error.code).toBe('INVALID_DATE_RANGE');
  });

  it('keeps accounts apart and requires the work-orders:read scope', async () => {
    const id = pump();
    pump(fixture.bob.id);
    const foreign = await get(`assetId=${id}`, fixture.bob.cookie);
    expect(foreign.status).toBe(404);
    expect((await foreign.json()).error.code).toBe('NOT_FOUND');
    // Bob's workspace holds only his own pump.
    const own = await data(get('', fixture.bob.cookie));
    expect(own.scope.assets).toBe(1);
    expect(own.data.failures).toBe(4);
    const mint = async (scopes: string[]) =>
      (
        await data(
          fixture.request('/auth/tokens', {
            method: 'POST',
            body: {
              name: scopes.join(' '),
              password: PASSWORD,
              scopes,
              expiresInDays: 1,
            },
          })
        )
      ).secret as string;
    const as = (secret: string) =>
      fixture.request(`/reliability/growth?assetId=${id}`, {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + secret },
      });
    const denied = await as(await mint(['assets:read', 'work-orders:write']));
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('INSUFFICIENT_SCOPE');
    const allowed = await as(await mint(['work-orders:read']));
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.data.failures).toBe(4);
  });

  it('lets every workspace role read the owner’s history', async () => {
    pump();
    const invitation = await data(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role: 'viewer', expiresInDays: 3 },
      })
    );
    const bob = (path: string, body: unknown) =>
      data(
        fixture.request(path, {
          method: 'POST',
          cookie: fixture.bob.cookie,
          body,
        })
      );
    await bob('/account/memberships/accept', { code: invitation.code });
    await bob('/account/memberships/active', { workspaceId: fixture.alice.id });
    const report = await data(get('equipmentType=Pump', fixture.bob.cookie));
    expect(report.scope.assets).toBe(1);
    expect(report.data.failures).toBe(4);
  });
});
