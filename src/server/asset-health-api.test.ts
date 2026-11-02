// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  assessCriticality,
  ASSET_HEALTH_RATE,
  fleetHealth,
  rankAssets,
  rankedAssets,
  type AssetHealth,
} from './operations';
import {
  ago,
  alert,
  asset,
  component,
  fixture,
  NOW,
  order,
  samples,
  setupAssetHealthFixture,
} from './asset-health.fixtures';

setupAssetHealthFixture();

describe('the fleet ranking', () => {
  function fleet() {
    const site = asset('Site', { type: 'Site' });
    const line = asset('Line', { type: 'Line', parentId: site });
    const charlie = asset('Charlie', { type: 'Press', parentId: line });
    const bravo = asset('Bravo', { type: 'Press' });
    const alpha = asset('Alpha');
    asset('Delta', { status: 'retired' });
    alert(charlie, { severity: 'critical', openedDaysAgo: 2 });
    alert(bravo, { severity: 'warning', openedDaysAgo: 2 });
    // Another account's alert never reaches Alice's ranking.
    alert(asset('Bob pump', { userId: fixture.bob.id }), {
      severity: 'critical',
      openedDaysAgo: 1,
      userId: fixture.bob.id,
    });
    return { site, line, charlie, bravo, alpha };
  }
  const page = (filters: Record<string, unknown> = {}) =>
    fleetHealth(
      fixture.db,
      fixture.alice.id,
      { limit: 50, offset: 0, ...filters },
      NOW
    );

  it('ranks assets in service worst first and counts them by band', () => {
    const { charlie } = fleet();
    const ranking = page();
    expect(ranking.items.map((item) => [item.asset.name, item.score])).toEqual([
      ['Charlie', 59],
      ['Bravo', 92],
      ['Alpha', 100],
      ['Line', 100],
      ['Site', 100],
    ]);
    expect(ranking).toMatchObject({
      total: 5,
      limit: 50,
      offset: 0,
      bands: { good: 4, watch: 0, poor: 1, critical: 0 },
      asOf: new Date(NOW).toISOString(),
      comparedWith: ago(30),
    });
    expect(ranking.items[0]).toEqual({
      asset: expect.objectContaining({ id: charlie }),
      score: 59,
      band: 'poor',
      trend: { previousScore: 100, change: -41, direction: 'worsening' },
      mainDriver: { key: 'alerts', driver: '1 critical alert active.' },
    });
    expect(ranking.items[2].mainDriver).toBeNull();
    expect(
      page({ limit: 2, offset: 1 }).items.map((item) => item.asset.name)
    ).toEqual(['Bravo', 'Alpha']);
  });

  it('shows each ranked asset with its criticality', () => {
    const { charlie, bravo } = fleet();
    assessCriticality(
      fixture.db,
      fixture.alice.id,
      charlie,
      {
        safety: 5,
        environment: 2,
        production: 4,
        cost: 3,
        likelihood: 4,
        note: '',
        version: 0,
      },
      NOW
    );
    const items = page().items;
    expect(
      items.map((item) => [item.asset.name, item.asset.criticality?.riskClass])
    ).toEqual([
      ['Charlie', 'A'],
      ['Bravo', undefined],
      ['Alpha', undefined],
      ['Line', undefined],
      ['Site', undefined],
    ]);
    // Criticality is shown beside health; it does not change the score or the order.
    expect(items[0].score).toBe(59);
    expect(items.find((item) => item.asset.id === bravo)!.score).toBe(92);
  });

  it('filters by equipment type and by everything below an asset', () => {
    const { site } = fleet();
    expect(
      page({ equipmentType: 'Press' }).items.map((item) => item.asset.name)
    ).toEqual(['Charlie', 'Bravo']);
    const below = page({ parentId: site });
    expect(below.items.map((item) => item.asset.name)).toEqual([
      'Charlie',
      'Line',
    ]);
    expect(below.bands).toEqual({ good: 1, watch: 0, poor: 1, critical: 0 });
    expect(page({ parentId: site, equipmentType: 'Line' }).total).toBe(1);
    const foreign = asset('Bob site', { userId: fixture.bob.id });
    expect(() => page({ parentId: foreign })).toThrow(
      expect.objectContaining({ status: 404 })
    );
  });

  it('reads the same number of statements however many assets it ranks', () => {
    fleet();
    const prepare = vi.spyOn(fixture.db, 'prepare');
    const few = rankedAssets(fixture.db, fixture.alice.id);
    rankAssets(fixture.db, fixture.alice.id, few, NOW);
    const statements = prepare.mock.calls.length;
    for (let index = 0; index < 60; index += 1) {
      const id = asset('Extra ' + index);
      alert(id, { severity: 'warning', openedDaysAgo: 1 });
      order(id, { type: 'corrective', status: 'open', createdDaysAgo: 3 });
      samples(id, [{ vibration: 1 }], 1);
    }
    prepare.mockClear();
    const many = rankedAssets(fixture.db, fixture.alice.id);
    const ranking = rankAssets(fixture.db, fixture.alice.id, many, NOW);
    expect(ranking.items).toHaveLength(65);
    expect(prepare.mock.calls.length).toBe(statements);
    expect(statements).toBe(7);
  });
});

describe('GET /assets/{id}/health and /assets/health', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function body<T = Record<string, never>>(
    response: Response | Promise<Response>,
    status = 200
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    return (await value.json()) as {
      data: T;
      error: { code: string; message: string };
    };
  }
  async function token(scopes: string[], assetId?: string) {
    const minted = await body<{ secret: string }>(
      fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Health',
          password: PASSWORD,
          scopes,
          expiresInDays: 1,
          ...(assetId ? { assetId } : {}),
        },
      }),
      201
    );
    return minted.data.secret;
  }
  const withToken = (secret: string, path: string) =>
    fixture.request(path, {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + secret },
    });
  const READS = [
    'assets:read',
    'alerts:read',
    'telemetry:read',
    'work-orders:read',
  ];

  it('answers one asset and the ranking for the workspace and nobody else', async () => {
    const pump = asset('Pump');
    alert(pump, { severity: 'warning', openedDaysAgo: 1 });
    asset('Fan');
    const one = await body<AssetHealth>(
      fixture.request(`/assets/${pump}/health`)
    );
    expect(one.data).toMatchObject({ score: 92, band: 'good' });
    expect(one.data.components).toHaveLength(6);
    const ranking = await body<{ items: { asset: { name: string } }[] }>(
      fixture.request('/assets/health?limit=1')
    );
    expect(ranking.data).toMatchObject({ total: 2, limit: 1, offset: 0 });
    expect(ranking.data.items.map((item) => item.asset.name)).toEqual(['Pump']);
    expect(
      (
        await body(
          fixture.request(`/assets/${pump}/health`, {
            cookie: fixture.bob.cookie,
          }),
          404
        )
      ).error.code
    ).toBe('NOT_FOUND');
    expect(
      (
        await body<{ total: number }>(
          fixture.request('/assets/health', { cookie: fixture.bob.cookie })
        )
      ).data.total
    ).toBe(0);
    expect(
      (
        await body(
          fixture.request(`/assets/health?parentId=${pump}`, {
            cookie: fixture.bob.cookie,
          }),
          404
        )
      ).error.code
    ).toBe('NOT_FOUND');
  });

  it('validates identifiers and filters', async () => {
    for (const path of [
      '/assets/health?limit=101',
      '/assets/health?offset=-1',
      '/assets/health?parentId=line-1',
      '/assets/health?equipmentType=',
      '/assets/health?status=active',
      '/assets/not-a-uuid/health',
    ])
      expect((await body(fixture.request(path), 400)).error.code, path).toBe(
        'VALIDATION_ERROR'
      );
  });

  it('needs the alert, telemetry and work-order read scopes on a token', async () => {
    const pump = asset('Pump');
    const narrow = await token(['assets:read']);
    expect(
      (await body(withToken(narrow, `/assets/${pump}/health`), 403)).error
    ).toEqual({
      code: 'INSUFFICIENT_SCOPE',
      message:
        'The health index also needs the alerts:read, telemetry:read, and work-orders:read scopes.',
    });
    const partial = await token([
      'assets:read',
      'alerts:read',
      'telemetry:read',
    ]);
    expect(
      (await body(withToken(partial, '/assets/health'), 403)).error.message
    ).toBe('The health index also needs the work-orders:read scope.');
    const refused = await withToken(
      await token(['work-orders:read']),
      '/assets/health'
    );
    expect(refused.status).toBe(403);
    expect(refused.headers.get('WWW-Authenticate')).toContain(
      'insufficient_scope'
    );
    const full = await token(READS);
    expect(
      (await body<AssetHealth>(withToken(full, `/assets/${pump}/health`))).data
        .score
    ).toBe(100);
    expect(
      (await body<{ total: number }>(withToken(full, '/assets/health'))).data
        .total
    ).toBe(1);
  });

  it("lets asset-bound tokens read their own asset's health and nothing more", async () => {
    const pump = asset('Pump');
    const other = asset('Other');
    alert(other, { severity: 'critical', openedDaysAgo: 1 });
    order(other, { type: 'corrective', status: 'open', createdDaysAgo: 1 });
    const telemetryOnly = await token(['assets:read', 'telemetry:read'], pump);
    expect(
      (await body(withToken(telemetryOnly, `/assets/${pump}/health`), 403))
        .error.code
    ).toBe('INSUFFICIENT_SCOPE');
    const bound = await token(READS, pump);
    expect(
      (await body<AssetHealth>(withToken(bound, `/assets/${pump}/health`))).data
        .score
    ).toBe(100);
    // The alert and work-order reads reach no list or other asset.
    for (const path of [
      `/assets/${other}/health`,
      '/assets/health',
      '/work-orders',
      '/alerts',
      '/reliability/weibull?assetId=' + pump,
    ])
      expect((await body(withToken(bound, path), 404)).error.code, path).toBe(
        'NOT_FOUND'
      );
    const broad = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: {
        name: 'Too broad',
        password: PASSWORD,
        scopes: ['assets:read', 'production:read'],
        expiresInDays: 1,
        assetId: pump,
      },
    });
    expect(broad.status).toBe(400);
  });

  it(`answers ${ASSET_HEALTH_RATE.maximum} health reads a minute to each person and token`, async () => {
    const pump = asset('Pump');
    // A refused request spends nothing.
    await body(fixture.request('/assets/health?limit=0'), 400);
    for (let index = 0; index < ASSET_HEALTH_RATE.maximum; index += 1)
      await body(
        fixture.request(index % 2 ? '/assets/health' : `/assets/${pump}/health`)
      );
    const refused = await fixture.request(`/assets/${pump}/health`);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    // A token has a budget of its own.
    await body(withToken(await token(READS), '/assets/health'));
    fixture.advance(ASSET_HEALTH_RATE.windowMs);
    await body(fixture.request('/assets/health'));
  });

  it('reads the account telemetry limit within a second and without holding it', async () => {
    const insert = fixture.db.prepare(
      'INSERT INTO telemetry (id, user_id, asset_id, recorded_at, received_at, readings_json) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const record = (assetId: string, at: number, readings: string) => {
      const time = new Date(at).toISOString();
      insert.run(randomUUID(), fixture.alice.id, assetId, time, time, readings);
    };
    // The account's 100,000 samples, all in the last week: 60,000 of the widest readings
    // a sample may carry, and 40,000 from sensors naming a new metric in every reading.
    const wide = asset('Wide');
    const longNames = JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 64 }, (_, k) => [
          ('reading ' + k).padEnd(64, '.'),
          123456.789 + k,
        ])
      )
    );
    const churning = Array.from({ length: 20 }, (_, index) =>
      asset('Churn ' + index)
    );
    fixture.db.exec('BEGIN');
    for (let index = 0; index < 60000; index += 1)
      record(wide, NOW - index * 10000, longNames);
    // Written as text: building objects of never-seen keys took seconds.
    for (let index = 0; index < 40000; index += 1) {
      const pairs = Array.from(
        { length: 64 },
        (_, k) => `"${index}.${k}":${k}`
      );
      record(
        churning[index % churning.length],
        NOW - index * 15000,
        `{${pairs.join(',')}}`
      );
    }
    fixture.db.exec('COMMIT');
    const measured = async (path: string) => {
      const memory = process.memoryUsage().rss;
      const started = performance.now();
      const response = await body<AssetHealth>(fixture.request(path));
      return {
        data: response.data,
        elapsed: performance.now() - started,
        grown: process.memoryUsage().rss - memory,
      };
    };
    const one = await measured(`/assets/${wide}/health`);
    expect(component(one.data, 'anomalies').driver).toBe(
      'No unusual readings among 320,000 readings in the last 7 days.'
    );
    const fleet = await measured('/assets/health?limit=100');
    expect(fleet.data).toMatchObject({ total: 21 });
    // Reading every sample, 100,000 wide ones on one asset took 3.6 s and 600 MB, and
    // the ranking of assets churning names 13 s.
    for (const { elapsed, grown } of [one, fleet]) {
      expect(elapsed).toBeLessThan(1000);
      expect(grown).toBeLessThan(100e6);
    }
  }, 60000);

  it('is open to every workspace role, viewers included', async () => {
    const pump = asset('Pump');
    const invite = await body<{ code: string }>(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role: 'viewer', expiresInDays: 3 },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/accept', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { code: invite.data.code },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/active', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { workspaceId: fixture.alice.id },
      })
    );
    const shared = await body<AssetHealth>(
      fixture.request(`/assets/${pump}/health`, { cookie: fixture.bob.cookie })
    );
    expect(shared.data.asset.id).toBe(pump);
  });
});
