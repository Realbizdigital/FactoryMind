// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { energyFiltersSchema } from './contracts';
import { ENERGY_RATE, energyPerformance } from './operations';
import {
  asset,
  fixture,
  plant,
  setupEnergyPerformanceFixture,
} from './energy-performance.fixtures';

setupEnergyPerformanceFixture();

describe('GET /energy/performance', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  const get = (query: string, cookie?: string) =>
    fixture.request('/energy/performance?' + query, { cookie });
  const mint = async (scopes: string[], assetId?: string) =>
    (
      await data(
        fixture.request('/auth/tokens', {
          method: 'POST',
          body: {
            name: scopes.join(' '),
            password: PASSWORD,
            scopes,
            expiresInDays: 1,
            ...(assetId ? { assetId } : {}),
          },
        })
      )
    ).secret as string;

  it('answers the analysis with the documented defaults', async () => {
    const { press, compressor } = plant();
    const query = new URLSearchParams({
      assetIds: `${press},${compressor}`,
      outputAssetIds: press,
      metric: 'energy_kwh',
    });
    const report = await data(get(query.toString()));
    expect(report).toEqual(
      energyPerformance(
        fixture.db,
        fixture.alice.id,
        fixture.alice.id,
        energyFiltersSchema.parse(Object.fromEntries(query)),
        fixture.now()
      )
    );
    expect(report).toMatchObject({
      status: 'fitted',
      parameters: {
        measure: 'counter',
        confidence: 0.95,
        baseline: { start: '2026-08-05', days: 56 },
        reporting: { end: '2026-10-27', days: 28 },
      },
      reporting: { days: 27, savingsPercent: 10 },
    });
    const tuned = await data(
      get(
        `${query}&confidence=0.99&measure=power&baselineStart=2026-09-01&baselineEnd=2026-09-30&reportingStart=2026-10-01&reportingEnd=2026-10-28`
      )
    );
    expect(tuned.parameters).toMatchObject({
      measure: 'power',
      confidence: 0.99,
      baseline: { days: 30 },
      reporting: { days: 28 },
    });
    expect(tuned.data.maximumGapHours).toBe(2);
  });

  it('validates the assets, metric, measure, periods and confidence', async () => {
    const press = asset('Press A');
    for (const query of [
      'metric=kwh',
      `assetIds=${press}`,
      `assetIds=${press},${press}&metric=kwh`,
      'assetIds=not-a-uuid&metric=kwh',
      `assetIds=${press}&outputAssetIds=&metric=kwh`,
      `assetIds=${press}&metric=kwh&measure=gas`,
      `assetIds=${press}&metric=kwh&confidence=95`,
      `assetIds=${press}&metric=kwh&reportingEnd=2026-10-28T00:00:00Z`,
      `assetIds=${press}&metric=kwh&since=2026-10-01`,
    ]) {
      const response = await get(query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code, query).toBe(
        'VALIDATION_ERROR'
      );
    }
    for (const query of [
      'reportingEnd=2026-10-29',
      'baselineStart=2026-09-22',
      'reportingStart=2026-10-28&reportingEnd=2026-10-27',
    ]) {
      const response = await get(`assetIds=${press}&metric=kwh&${query}`);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code, query).toBe(
        'INVALID_DATE_RANGE'
      );
    }
  });

  it('keeps accounts apart and needs telemetry and production read scopes', async () => {
    const { press } = plant();
    const bobPress = asset('Bob press', fixture.bob.id);
    const foreign = await get(
      `assetIds=${press}&metric=energy_kwh`,
      fixture.bob.cookie
    );
    expect(foreign.status).toBe(404);
    expect((await foreign.json()).error.code).toBe('NOT_FOUND');
    const mixed = await get(
      `assetIds=${press}&outputAssetIds=${bobPress}&metric=energy_kwh`
    );
    expect(mixed.status).toBe(404);
    const as = (secret: string) =>
      fixture.request(
        `/energy/performance?assetIds=${press}&metric=energy_kwh`,
        {
          cookie: '',
          origin: '',
          headers: { Authorization: 'Bearer ' + secret },
        }
      );
    // Telemetry alone would reveal no production counts.
    const telemetryOnly = await as(await mint(['telemetry:read']));
    expect(telemetryOnly.status).toBe(403);
    expect(telemetryOnly.headers.get('WWW-Authenticate')).toContain(
      'insufficient_scope'
    );
    expect((await telemetryOnly.json()).error.code).toBe('INSUFFICIENT_SCOPE');
    const productionOnly = await as(await mint(['production:read']));
    expect(productionOnly.status).toBe(403);
    expect((await productionOnly.json()).error.code).toBe('INSUFFICIENT_SCOPE');
    // Asset-bound tokens hold no production scope and reach only their own asset's paths.
    const bound = await as(await mint(['telemetry:read'], press));
    expect(bound.status).toBe(404);
    const allowed = await as(await mint(['telemetry:read', 'production:read']));
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.data.assets[0].readings).toBe(2017);
  });

  it('budgets analyses without counting refused requests', async () => {
    const press = asset('Press A');
    const query = `assetIds=${press}&metric=energy_kwh`;
    // Requests refused before any data is read do not use the budget.
    expect((await get(`${query}&reportingEnd=2099-01-01`)).status).toBe(400);
    expect(
      (await get(`assetIds=${asset('Bob press', fixture.bob.id)}&metric=x`))
        .status
    ).toBe(404);
    for (let index = 0; index < ENERGY_RATE.maximum; index += 1)
      expect((await get(query)).status).toBe(200);
    const limited = await get(query);
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // Another workspace keeps its own budget, and the window moves on.
    expect(
      (
        await get(
          `assetIds=${asset('Bob meter', fixture.bob.id)}&metric=x`,
          fixture.bob.cookie
        )
      ).status
    ).toBe(200);
    fixture.advance(ENERGY_RATE.windowMs);
    expect((await get(query)).status).toBe(200);
  });

  it('lets every workspace role read the owner’s energy performance', async () => {
    const { press } = plant();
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
    const report = await data(
      get(`assetIds=${press}&metric=energy_kwh`, fixture.bob.cookie)
    );
    expect(report.data.assets[0]).toMatchObject({
      name: 'Press A',
      readings: 2017,
    });
  });
});
