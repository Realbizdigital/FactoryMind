// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { isoWeekOf } from '@/lib/iso-week';
import {
  assessCriticality,
  ASSET_HEALTH_RATE,
  assetHealth,
  fleetHealth,
  HEALTH_METRIC_LIMIT,
  rankAssets,
  rankedAssets,
  type AssetHealth,
} from './operations';
import { ANOMALY_SAMPLE_LIMIT } from './telemetry-anomalies';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
let NOW: number;
beforeEach(async () => {
  fixture = await backendFixture();
  NOW = fixture.now();
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

const DAY = 86400000;
const HOUR = 3600000;
const MINUTE = 60000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function asset(
  name: string,
  options: {
    status?: string;
    type?: string;
    parentId?: string | null;
    createdDaysAgo?: number;
    userId?: string;
  } = {}
) {
  const id = randomUUID();
  const created = ago(options.createdDaysAgo ?? 400);
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, '', ?, 1, ?, ?, ?)"
    )
    .run(
      id,
      options.userId ?? fixture.alice.id,
      name,
      options.type ?? 'Pump',
      options.status ?? 'active',
      created,
      created,
      options.parentId ?? null
    );
  return id;
}

function order(
  assetId: string,
  options: {
    type: string;
    status: string;
    createdDaysAgo: number;
    startedDaysAgo?: number;
    completedDaysAgo?: number;
    dueDaysAgo?: number;
    updatedDaysAgo?: number;
    userId?: string;
    /** The ISO week the order is scheduled for. */
    week?: string;
    /** Service-level clocks: when the response and resolution are due, and the response came. */
    responseDueDaysAgo?: number;
    respondedDaysAgo?: number;
    resolutionDueDaysAgo?: number;
  }
) {
  const at = (days: number | undefined) =>
    days === undefined ? null : ago(days);
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, started_at, completed_at, version, created_at, updated_at, scheduled_week, sla_response_due_at, sla_responded_at, sla_resolution_due_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      randomUUID(),
      options.userId ?? fixture.alice.id,
      assetId,
      options.status,
      at(options.dueDaysAgo),
      options.type,
      at(options.startedDaysAgo),
      at(options.completedDaysAgo),
      ago(options.createdDaysAgo),
      at(
        options.updatedDaysAgo ??
          options.completedDaysAgo ??
          options.createdDaysAgo
      ),
      options.week ?? null,
      at(options.responseDueDaysAgo),
      at(options.respondedDaysAgo),
      at(options.resolutionDueDaysAgo)
    );
}

function alert(
  assetId: string,
  options: {
    severity: 'warning' | 'critical';
    openedDaysAgo: number;
    acknowledgedDaysAgo?: number;
    resolvedDaysAgo?: number;
    userId?: string;
  }
) {
  const at = (days: number | undefined) =>
    days === undefined ? null : ago(days);
  const status =
    options.resolvedDaysAgo !== undefined
      ? 'resolved'
      : options.acknowledgedDaysAgo !== undefined
        ? 'acknowledged'
        : 'open';
  fixture.db
    .prepare(
      "INSERT INTO alerts (id, user_id, rule_id, asset_id, work_order_id, rule_name, metric, operator, threshold, severity, status, first_value, last_value, peak_value, occurrences, first_seen_at, last_seen_at, cleared_at, acknowledged_at, resolved_at, version, created_at, updated_at) VALUES (?, ?, NULL, ?, NULL, 'Seeded', 'temperature', 'gt', 80, ?, ?, 90, 90, 90, 1, ?, ?, NULL, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      options.userId ?? fixture.alice.id,
      assetId,
      options.severity,
      status,
      ago(options.openedDaysAgo),
      ago(options.openedDaysAgo),
      at(options.acknowledgedDaysAgo),
      at(options.resolvedDaysAgo),
      ago(options.openedDaysAgo),
      ago(options.openedDaysAgo)
    );
}

/**
 * One sample every `every` milliseconds, an hour by default, the newest `endHoursAgo`
 * hours ago.
 */
function samples(
  assetId: string,
  readings: Record<string, unknown>[],
  endHoursAgo: number,
  every = HOUR
) {
  const insert = fixture.db.prepare(
    'INSERT INTO telemetry (id, user_id, asset_id, recorded_at, received_at, readings_json) VALUES (?, ?, ?, ?, ?, ?)'
  );
  readings.forEach((reading, index) => {
    const at = new Date(
      NOW - endHoursAgo * HOUR - (readings.length - 1 - index) * every
    ).toISOString();
    insert.run(
      randomUUID(),
      fixture.alice.id,
      assetId,
      at,
      at,
      JSON.stringify(reading)
    );
  });
}

const component = (health: AssetHealth, key: string) =>
  health.components.find((entry) => entry.key === key)!;
const summary = (health: AssetHealth) =>
  health.components.map((entry) => [entry.key, entry.value, entry.driver]);

describe('one asset', () => {
  it('reads alerts, failures, preventive work and open work as they stood now and 30 days ago', () => {
    const pump = asset('Pump');
    // Failures 200 and 25 days ago, a preventive replacement in between.
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 200,
      completedDaysAgo: 199,
    });
    order(pump, {
      type: 'preventive',
      status: 'completed',
      createdDaysAgo: 50,
      dueDaysAgo: 40,
      startedDaysAgo: 41,
      completedDaysAgo: 41,
    });
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 25,
      completedDaysAgo: 24,
    });
    order(pump, {
      type: 'inspection',
      status: 'open',
      createdDaysAgo: 10,
      dueDaysAgo: 5,
    });
    order(pump, {
      type: 'corrective',
      status: 'in_progress',
      createdDaysAgo: 35,
    });
    alert(pump, { severity: 'warning', openedDaysAgo: 10 });

    const health = assetHealth(fixture.db, fixture.alice.id, pump, NOW);
    expect(summary(health)).toEqual([
      ['alerts', 80, '1 warning alert active.'],
      ['anomalies', null, 'Too few readings in the last 7 days to screen.'],
      [
        'failures',
        48,
        '2 failures in the last 365 days (2 a year of service), the last reported 25 days ago.',
      ],
      [
        'preventive',
        35,
        '1 of 2 orders due in the last 90 days done on time; 1 overdue by 5 days.',
      ],
      ['backlog', 67, '2 open work orders, the oldest opened 35 days ago.'],
      ['freshness', null, 'No telemetry reported yet.'],
    ]);
    expect(component(health, 'alerts').effectiveWeight).toBe(33.3);
    expect(health).toMatchObject({
      asOf: new Date(NOW).toISOString(),
      comparedWith: ago(30),
      score: 60,
      band: 'watch',
      cappedBy: null,
      // 30 days ago: no alert, one failure 170 days old, the preventive order on time
      // and the open order five days old.
      trend: { previousScore: 95, change: -35, direction: 'worsening' },
    });
    expect(health.asset).toMatchObject({ id: pump, name: 'Pump' });
  });

  it('charges open work past a service-level target or its scheduled week', () => {
    const pump = asset('Pump');
    const open = { type: 'corrective', status: 'open' };
    const started = { type: 'corrective', status: 'in_progress' };
    // Not started a day after its response was due.
    order(pump, { ...open, createdDaysAgo: 2, responseDueDaysAgo: 1 });
    // Started a day late: the response was missed even though work is under way.
    order(pump, {
      ...started,
      createdDaysAgo: 3,
      responseDueDaysAgo: 2,
      respondedDaysAgo: 1,
    });
    // Started in time, with its resolution not due yet.
    order(pump, {
      ...started,
      createdDaysAgo: 3,
      responseDueDaysAgo: 2.5,
      respondedDaysAgo: 2.9,
      resolutionDueDaysAgo: -2,
    });
    order(pump, {
      ...open,
      createdDaysAgo: 5,
      week: isoWeekOf(NOW - 14 * DAY),
    });
    order(pump, { ...open, createdDaysAgo: 1, week: isoWeekOf(NOW) });
    const health = assetHealth(fixture.db, fixture.alice.id, pump, NOW);
    // 25 x 14 / 30 for the ages, 2 x 20 for the breaches and 10 for the missed week.
    expect(component(health, 'backlog')).toMatchObject({
      value: 38,
      driver:
        '5 open work orders, the oldest opened 5 days ago; 2 past their service-level targets; 1 still open after its scheduled week.',
    });
    // Work completed late is history, not open work, so it charges nothing here.
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 4,
      completedDaysAgo: 0.5,
      resolutionDueDaysAgo: 3,
    });
    expect(
      component(assetHealth(fixture.db, fixture.alice.id, pump, NOW), 'backlog')
        .value
    ).toBe(38);
  });

  it('screens recent readings and rates their freshness', () => {
    const fan = asset('Fan');
    const vibration = Array.from({ length: 48 }, (_, index) => ({
      vibration: index === 10 || index === 20 ? 9 : 1 + (index % 5) / 10,
      mode: 'auto',
      ...(index < 10 ? { temperature: 40 } : {}),
    }));
    samples(fan, vibration, 3);
    // Older spikes fall outside the seven-day window.
    samples(
      fan,
      Array.from({ length: 30 }, () => ({ vibration: 50 })),
      240
    );
    const health = assetHealth(fixture.db, fixture.alice.id, fan, NOW);
    expect(component(health, 'anomalies')).toMatchObject({
      value: 58,
      driver: 'vibration: 2 of 48 readings unusual (4.2%) in the last 7 days.',
    });
    expect(component(health, 'freshness')).toMatchObject({
      value: 91,
      driver: 'Last reading 3 hours ago.',
    });
    // Nothing had been reported 30 days ago, so both components were left out then.
    expect(health.trend).toMatchObject({ previousScore: 100 });
  });

  it('screens the newest samples of the window, as many as the anomaly endpoint reads', () => {
    const fan = asset('Fan');
    // The ten oldest samples, all spikes, fall beyond the limit.
    const readings = Array.from(
      { length: ANOMALY_SAMPLE_LIMIT + 10 },
      (_, index) => ({ vibration: index < 10 ? 9 : 1 + (index % 5) / 10 })
    );
    samples(fan, readings, 0, MINUTE);
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, fan, NOW),
        'anomalies'
      )
    ).toMatchObject({
      value: 100,
      driver: 'No unusual readings among 5,000 readings in the last 7 days.',
    });
  });

  it('stops screening at an older sample that names more metrics than the limit', () => {
    const press = asset('Press');
    const set = (prefix: string) =>
      Object.fromEntries(
        Array.from({ length: HEALTH_METRIC_LIMIT / 2 }, (_, k) => [
          prefix + k,
          1,
        ])
      );
    // A sensor alternating two full sets of readings is screened whole.
    samples(
      press,
      Array.from({ length: 60 }, (_, index) => set(index % 2 ? 'a' : 'b')),
      0,
      MINUTE
    );
    // Older samples add one metric too many: neither it nor their other readings count.
    samples(
      press,
      Array.from({ length: 30 }, (_, index) => ({
        a0: 1,
        spiky: index % 10 ? 1 : 50,
      })),
      1
    );
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, press, NOW),
        'anomalies'
      )
    ).toMatchObject({
      value: 100,
      driver: 'No unusual readings among 3,840 readings in the last 7 days.',
    });
  });

  it('leaves freshness out for assets that are not active', () => {
    const spare = asset('Spare', { status: 'offline' });
    samples(spare, [{ vibration: 1 }], 100);
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, spare, NOW),
        'freshness'
      )
    ).toMatchObject({
      applies: false,
      driver: 'Not active, so no telemetry is expected.',
    });
  });

  it('replays acknowledgement, resolution and cancellation at the earlier instant', () => {
    const press = asset('Press');
    alert(press, {
      severity: 'critical',
      openedDaysAgo: 40,
      acknowledgedDaysAgo: 35,
      resolvedDaysAgo: 10,
    });
    alert(press, {
      severity: 'warning',
      openedDaysAgo: 40,
      resolvedDaysAgo: 31,
    });
    alert(press, { severity: 'critical', openedDaysAgo: 2 });
    order(press, {
      type: 'corrective',
      status: 'cancelled',
      createdDaysAgo: 40,
      updatedDaysAgo: 5,
    });
    const health = assetHealth(fixture.db, fixture.alice.id, press, NOW);
    expect(component(health, 'alerts').driver).toBe('1 critical alert active.');
    expect(component(health, 'backlog').driver).toBe('No open work orders.');
    expect(health).toMatchObject({
      score: 59,
      band: 'poor',
      cappedBy:
        'An unacknowledged critical alert holds the index at 59 or below.',
    });
    // Then: the acknowledged critical alert (75) and the cancelled order open 10 days.
    // (75 x 25 + 100 x 20 + 92 x 15) / 60 = 87.6
    expect(health.trend).toEqual({
      previousScore: 88,
      change: -29,
      direction: 'worsening',
    });
  });

  it('has no trend for an asset registered within 30 days, and hides other accounts', () => {
    const fresh = asset('New', { createdDaysAgo: 3 });
    expect(
      assetHealth(fixture.db, fixture.alice.id, fresh, NOW).trend
    ).toBeNull();
    const foreign = asset('Foreign', { userId: fixture.bob.id });
    expect(() =>
      assetHealth(fixture.db, fixture.alice.id, foreign, NOW)
    ).toThrow(expect.objectContaining({ status: 404 }));
  });
});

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
