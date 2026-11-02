// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeGrowth,
  expectedFailures,
  failureIntensity,
} from '@/lib/reliability-growth';
import { backendFixture } from '@/test/backend-fixtures';
import { growthFiltersSchema } from './contracts';
import {
  GROWTH_PLOT_POINTS,
  reliabilityGrowth,
  weibullAnalysis,
} from './operations';
import { LIFE_ORDER_LIMIT } from './operations/service-lives';
import { ApiError } from './errors';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
const HOUR = 3600000;
const DAY = 86400000;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const iso = (time: number) => new Date(time).toISOString();
const start = Date.parse('2025-01-01T00:00:00.000Z');
const at = (hours: number) => start + Math.round(hours * HOUR);
/** An asset registered `hours` after the start. */
function asset(name: string, equipmentType = 'Pump', hours = 0, userId = '') {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'active', 1, ?, ?)"
    )
    .run(
      id,
      userId || fixture.alice.id,
      name,
      equipmentType,
      iso(at(hours)),
      iso(at(hours))
    );
  return id;
}
/** A completed order on the asset's account, reported (or, when planned, started) and completed at these hours. */
function order(
  assetId: string,
  maintenanceType: string | null,
  reported: number,
  completed = reported,
  problemCode: string | null = null
) {
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, problem_code, started_at, completed_at, version, created_at, updated_at) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, 'Seeded', '', 'medium', 'completed', ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      assetId,
      assetId,
      maintenanceType,
      problemCode,
      iso(at(reported)),
      iso(at(completed)),
      iso(at(reported)),
      iso(at(completed))
    );
}
const growth = (query: Record<string, string>) =>
  reliabilityGrowth(
    fixture.db,
    fixture.alice.id,
    growthFiltersSchema.parse(query),
    fixture.now()
  );
const window = (hours: number) => ({
  since: iso(start),
  until: iso(at(hours)),
});

describe('reliability growth', () => {
  it('puts the failures of every asset in scope on one operating-time axis', () => {
    const a = asset('Pump A');
    const b = asset('Pump B', 'Pump', 200);
    const fan = asset('Fan', 'Fan');
    // A fails at 100 h and is repaired by 105 h; a second report of that failure at
    // 101 h is closed at 106 h. A leak at 400 h is fixed at once, and a preventive
    // replacement starts at 600 h and ends at 610 h. Inspections renew nothing.
    order(a, 'corrective', 100, 105);
    order(a, 'corrective', 101, 106);
    order(a, 'corrective', 400, 400, 'LEAK');
    order(a, 'preventive', 600, 610);
    order(a, 'inspection', 700, 701);
    // B joins at 200 h and fails at 500 h (repaired by 502 h) and at 900 h.
    order(b, 'corrective', 500, 502);
    order(b, 'corrective', 900);
    order(fan, 'corrective', 300);
    const report = growth({ equipmentType: 'Pump', ...window(1000) });
    // Fleet hours at each failure: A alone to 100; then A 394 and B 200 by 400 h;
    // 494 + 300 by 500 h; 884 + 698 by 900 h; 984 + 798 at the end.
    expect(report.data).toEqual({
      failures: 4,
      excluded: 1,
      ordersRead: 6,
      truncated: false,
      operatingHours: 1782,
      assetsInService: 2,
    });
    expect(report.plot.points).toEqual([
      { hours: 100, failures: 1 },
      { hours: 594, failures: 2 },
      { hours: 794, failures: 3 },
      { hours: 1582, failures: 4 },
    ]);
    const expected = analyzeGrowth([100, 594, 794, 1582], 1782, 0.9);
    if (expected.status !== 'fitted') throw new Error('expected a fit');
    expect(report).toMatchObject({
      scope: {
        assetId: null,
        equipmentType: 'Pump',
        problemCode: null,
        assets: 2,
      },
      window: { since: iso(start), until: iso(at(1000)) },
      status: 'fitted',
      confidence: 0.9,
      fit: {
        beta: expect.closeTo(expected.fit.beta, 5),
        betaUnbiased: expect.closeTo(expected.fit.betaUnbiased, 5),
        lambda: expect.closeTo(expected.fit.lambda, 6),
        betaLower: expect.closeTo(expected.fit.betaLower, 5),
        betaUpper: expect.closeTo(expected.fit.betaUpper, 5),
        trend: expected.fit.trend,
      },
      goodnessOfFit: {
        statistic: expect.closeTo(expected.goodnessOfFit.statistic, 5),
        criticalValue: 0.155,
        significance: 0.1,
        rejected: expected.goodnessOfFit.rejected,
      },
      changePoint: null,
      current: {
        basis: 'whole-history',
        mtbfHours: expect.closeTo(1 / failureIntensity(expected.fit), 2),
        cumulativeMtbfHours: 445.5,
      },
      // Two pumps in service for 30 days add 1440 operating hours.
      projection: {
        days: 30,
        operatingHours: 1440,
        expectedFailures: expect.closeTo(
          expectedFailures(expected.fit, 1782, 3222),
          3
        ),
      },
    });
    expect(report.plot.curves).toHaveLength(1);
    expect(report.plot.curves[0][0].hours).toBe(100);
    expect(report.plot.curves[0].at(-1)).toEqual({ hours: 1782, failures: 4 });

    // The Weibull analysis counts the same failures and orders over the same window.
    const weibull = weibullAnalysis(
      fixture.db,
      fixture.alice.id,
      { equipmentType: 'Pump', ...window(1000) },
      fixture.now()
    );
    expect(weibull.data).toMatchObject({
      failures: 4,
      excluded: 1,
      ordersRead: 6,
    });
    // For one failure mode only its failures count; repairs of others still stop the clock.
    const leak = growth({
      equipmentType: 'Pump',
      problemCode: 'leak',
      ...window(1000),
    });
    expect(leak.data).toMatchObject({ failures: 1, operatingHours: 1782 });
    expect(leak.plot.points).toEqual([{ hours: 594, failures: 1 }]);
    expect(leak.status).toBe('insufficient-data');
    // The whole workspace adds the fan, which has run since the start.
    const all = growth(window(1000));
    expect(all.scope).toMatchObject({ equipmentType: null, assets: 3 });
    expect(all.data).toMatchObject({ failures: 5, operatingHours: 2782 });
    expect(all.data.failures).toBe(
      weibull.data.failures +
        weibullAnalysis(
          fixture.db,
          fixture.alice.id,
          { equipmentType: 'Fan', ...window(1000) },
          fixture.now()
        ).data.failures
    );
    expect(growth({ assetId: b, ...window(1000) }).data).toMatchObject({
      failures: 2,
      operatingHours: 798,
      assetsInService: 1,
    });
  });

  it('reproduces Crow’s three systems from their work-order histories', () => {
    // Crow (1974): three systems run together for 2000 hours. Published β 0.453.
    const systems = [
      [1.2, 55.6, 72.7, 111.9, 121.9, 303.6, 326.9, 1568.4, 1913.5],
      [
        1.4, 35.0, 46.8, 65.9, 181.1, 712.6, 1005.7, 1029.9, 1675.7, 1787.5,
        1867.0,
      ],
      [
        0.3, 32.6, 33.4, 241.7, 396.2, 444.4, 480.8, 588.9, 1043.9, 1136.1,
        1288.1, 1408.1, 1439.4, 1604.8,
      ],
    ];
    systems.forEach((failures, index) => {
      const id = asset(`System ${index + 1}`, 'Test rig');
      for (const hours of failures) order(id, 'corrective', hours);
    });
    const report = growth({
      equipmentType: 'Test rig',
      horizonDays: '10',
      confidence: '0.95',
      ...window(2000),
    });
    expect(report.data).toMatchObject({
      failures: 34,
      excluded: 0,
      operatingHours: 6000,
      assetsInService: 3,
    });
    expect(report.fit!.beta).toBeCloseTo(0.453, 3);
    // λ on the fleet axis is 34 / 6000^β; Crow's per-system 0.362 is λ·3^(β-1).
    expect(report.fit!.lambda * 3 ** (report.fit!.beta - 1)).toBeCloseTo(
      0.36224,
      4
    );
    expect(report.fit!.trend).toBe('improving');
    expect(report.goodnessOfFit).toMatchObject({
      significance: 0.05,
      criticalValue: expect.closeTo(0.218, 3),
      rejected: false,
    });
    expect(report.current!.mtbfHours).toBeCloseTo(
      6000 / (34 * report.fit!.beta),
      1
    );
    expect(report.projection).toEqual({
      days: 10,
      operatingHours: 720,
      expectedFailures: expect.closeTo(
        34 * ((6720 / 6000) ** report.fit!.beta - 1),
        2
      ),
    });
    expect(report.interpretation).toMatch(
      /^β 0\.453 \(95% interval 0\.\d+-0\.\d+\) is below 1: failures are becoming rarer/
    );
    expect(report.interpretation).toContain(
      'At the current rate there is one failure every 390 operating hours (instantaneous MTBF), against 176 on average over the history.'
    );
    expect(report.interpretation).toMatch(
      /About 1\.\d+ failures are expected in the next 10 days\.$/
    );
  });

  it('takes the current rate and projection from after a change point', () => {
    // A failure every 20 hours until 600 h, then one every 200 hours after a fix.
    const id = asset('Compressor', 'Compressor');
    const failures = [
      ...Array.from({ length: 30 }, (_, index) => 20 * (index + 1)),
      ...Array.from({ length: 10 }, (_, index) => 800 + 200 * index),
    ];
    for (const hours of failures) order(id, 'corrective', hours);
    const report = growth({ assetId: id, ...window(2700) });
    expect(report.fit!.trend).toBe('improving');
    expect(report.changePoint).toMatchObject({
      operatingHours: 600,
      at: iso(at(600)),
      likelihoodRatio: expect.any(Number),
      segments: [
        { fromHours: 0, toHours: 600, failures: 30, trend: 'steady' },
        { fromHours: 600, toHours: 2700, failures: 10 },
      ],
    });
    expect(report.changePoint!.likelihoodRatio).toBeGreaterThan(16);
    expect(report.current!.basis).toBe('latest-segment');
    expect(report.current!.mtbfHours).toBeGreaterThan(150);
    expect(report.current!.mtbfHours).toBeLessThan(300);
    expect(report.current!.cumulativeMtbfHours).toBe(67.5);
    expect(report.projection!.expectedFailures).toBeGreaterThan(2);
    expect(report.projection!.expectedFailures).toBeLessThan(5);
    expect(report.interpretation).toContain(
      'The history splits at 600 operating hours, after the failure reported 2025-01-26'
    );
    expect(report.interpretation).toContain(
      'The current rate and the projection come from the later stretch.'
    );
    // The segment curves meet at the change point.
    const [whole, before, after] = report.plot.curves;
    expect(whole.at(-1)!.failures).toBe(40);
    expect(before.at(-1)).toEqual({ hours: 600, failures: 30 });
    expect(after[0]).toEqual({ hours: 600, failures: 30 });
    expect(after.at(-1)).toEqual({ hours: 2700, failures: 40 });
  });

  it('does not project a site-wide outage at the end of the history forward', () => {
    // Twelve pumps fail every 200 hours, staggered, then all fail in the same minute.
    const pumps = Array.from({ length: 12 }, (_, index) =>
      asset(`Booster ${index}`, 'Booster')
    );
    pumps.forEach((id, index) => {
      for (let hours = 15 * index + 10; hours < 1990; hours += 200)
        order(id, 'corrective', hours);
      order(id, 'corrective', 1999.9);
    });
    const report = growth({ equipmentType: 'Booster', ...window(2000) });
    expect(report.data).toMatchObject({ failures: 132, operatingHours: 24000 });
    // The twelve simultaneous failures would make a last segment of their own whose
    // steep curve projected thousands of failures; they are no power law, so the
    // whole history sets the rate: about one failure every 200 hours per pump.
    expect(report.changePoint).toBeNull();
    expect(report.current!.basis).toBe('whole-history');
    expect(report.projection!.operatingHours).toBe(12 * 720);
    expect(report.projection!.expectedFailures).toBeGreaterThan(40);
    expect(report.projection!.expectedFailures).toBeLessThan(80);
  });

  it('explains histories too thin or crowded for a trend', () => {
    const none = growth({ equipmentType: 'Turbine', ...window(100) });
    expect(none).toMatchObject({
      scope: { assets: 0 },
      data: { failures: 0, operatingHours: 0, assetsInService: 0 },
      status: 'insufficient-data',
      fit: null,
      goodnessOfFit: null,
      changePoint: null,
      current: null,
      projection: null,
      plot: { points: [], truncated: false, curves: [] },
    });
    expect(none.interpretation).toMatch(
      /^0 failures found; a reliability growth fit needs at least 3\./
    );
    // Three failures in the last hours of a retired press: its service ends at the last
    // repair, since its retirement date is not recorded, so they crowd at the end.
    const press = asset('Press', 'Press');
    for (const hours of [998, 999, 1000]) order(press, 'corrective', hours);
    fixture.db
      .prepare("UPDATE assets SET status = 'retired' WHERE id = ?")
      .run(press);
    const burst = growth({ assetId: press, ...window(5000) });
    expect(burst.data).toMatchObject({
      failures: 3,
      operatingHours: 1000,
      assetsInService: 0,
    });
    expect(burst.interpretation).toMatch(
      /^The 3 failures crowd into the very end of the operating history, so β would be above 20/
    );
    // Three failures in the first seconds of years of service.
    const drill = asset('Drill', 'Drill');
    for (const hours of [0.001, 0.002, 0.003])
      order(drill, 'corrective', hours);
    expect(growth({ assetId: drill, ...window(15000) }).interpretation).toMatch(
      /^The 3 failures crowd into the very start of the operating history, so β would be below 0\.1/
    );
    // A retired fleet still has a rate, but no hours ahead.
    const pump = asset('Retired pump', 'Old pump');
    for (const hours of [100, 300, 450, 520]) order(pump, 'corrective', hours);
    fixture.db
      .prepare("UPDATE assets SET status = 'retired' WHERE id = ?")
      .run(pump);
    const retired = growth({ assetId: pump, ...window(5000) });
    expect(retired.projection).toEqual({
      days: 30,
      operatingHours: 0,
      expectedFailures: 0,
    });
    expect(retired.interpretation).toContain(
      'No asset in scope is in service, so no failures are projected.'
    );
  });

  it('defaults to ten years of history, bounds the orders read and the plot', () => {
    // Hourly failures from the start of 2024, so that all of them lie before now.
    const origin = Date.parse('2024-01-01T00:00:00.000Z');
    const id = asset('Busy', 'Pump', (origin - start) / HOUR);
    const insert = fixture.db.prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, started_at, completed_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', 'completed', 'corrective', ?, ?, 1, ?, ?)"
    );
    fixture.db.exec('BEGIN');
    for (let index = 1; index <= LIFE_ORDER_LIMIT + 1; index += 1) {
      const time = iso(origin + index * HOUR + (index % 7) * 60000);
      insert.run(randomUUID(), fixture.alice.id, id, time, time, time, time);
    }
    fixture.db.exec('COMMIT');
    const report = growth({ assetId: id });
    expect(report.data).toMatchObject({
      ordersRead: LIFE_ORDER_LIMIT,
      truncated: true,
      failures: LIFE_ORDER_LIMIT - 1,
    });
    // The oldest order is left out, so lives are traced from the oldest one read.
    expect(report.window).toEqual({
      since: iso(origin + 2 * HOUR + 2 * 60000),
      until: iso(fixture.now()),
    });
    expect(report.plot.points).toHaveLength(GROWTH_PLOT_POINTS);
    expect(report.plot.truncated).toBe(true);
    const hours = report.plot.points.map((point) => point.hours);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
    expect(report.plot.points.at(-1)!.failures).toBe(LIFE_ORDER_LIMIT - 1);
    // Without the order limit the default window reaches back ten years.
    const quiet = asset('Quiet', 'Quiet');
    expect(growth({ assetId: quiet }).window.since).toBe(
      iso(fixture.now() - 3653 * DAY)
    );
  });

  it('refuses foreign assets and windows out of range', () => {
    const foreign = asset('Foreign', 'Pump', 0, fixture.bob.id);
    expect(() => growth({ assetId: foreign })).toThrow(
      expect.objectContaining({ status: 404 })
    );
    expect(growth({ equipmentType: 'Pump' }).scope.assets).toBe(0);
    const ranges: Record<string, string>[] = [
      { since: iso(at(10)), until: iso(at(5)) },
      { since: iso(fixture.now() - 3654 * DAY), until: iso(fixture.now()) },
      { until: iso(fixture.now() + HOUR) },
    ];
    for (const range of ranges) {
      let error: unknown;
      try {
        growth(range);
      } catch (cause) {
        error = cause;
      }
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INVALID_DATE_RANGE');
    }
  });
});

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
