// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeLife, optimalReplacement } from '@/lib/weibull';
import { backendFixture } from '@/test/backend-fixtures';
import type { WeibullReport, WorkOrder } from './operations';
import { WEIBULL_PLOT_POINTS } from './operations';
import { LIFE_ORDER_LIMIT } from './operations/service-lives';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
const HOUR = 3600000;
beforeEach(async () => {
  fixture = await backendFixture();
  // Life histories span far longer than the fixture's eight-hour sessions.
  fixture.db
    .prepare('UPDATE sessions SET expires_ms = ?')
    .run(fixture.now() + 5 * 365 * 86400000);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const post = (path: string, body: unknown, cookie?: string) =>
  data(fixture.request(path, { method: 'POST', body, cookie }));
const asset = (name: string, equipmentType = 'Pump', cookie?: string) =>
  post('/assets', { name, equipmentType }, cookie);
const weibull = (query: string, cookie?: string): Promise<WeibullReport> =>
  data(fixture.request('/reliability/weibull?' + query, { cookie }));
async function move(value: WorkOrder, status: string, afterHours: number) {
  fixture.advance(afterHours * HOUR);
  return (await data(
    fixture.request('/work-orders/' + value.id, {
      method: 'PATCH',
      body: { status, version: value.version },
    })
  )) as WorkOrder;
}
/** Report an order now, start it and complete it after the given hours. */
async function work(
  assetId: string,
  body: Record<string, unknown>,
  startAfter: number,
  completeAfter: number
) {
  const order = await post('/work-orders', { title: 'Work', assetId, ...body });
  return move(
    await move(order, 'in_progress', startAfter),
    'completed',
    completeAfter
  );
}
const iso = (time: number) => new Date(time).toISOString();
/** Store a completed order directly, for histories longer than the API makes practical. */
function storeOrder(
  assetId: string,
  maintenanceType: string | null,
  problemCode: string | null,
  reported: number,
  completed = reported
) {
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, problem_code, started_at, completed_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', 'completed', ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      assetId,
      maintenanceType,
      problemCode,
      iso(reported),
      iso(completed),
      iso(reported),
      iso(completed)
    );
}
/** An asset registered at `start` that fails after each of `lives` hours, repaired at once. */
async function history(name: string, start: number, lives: number[]) {
  const created = await asset(name);
  fixture.db
    .prepare('UPDATE assets SET created_at = ? WHERE id = ?')
    .run(iso(start), created.id);
  let renewed = start;
  for (const life of lives) {
    renewed += Math.round(life * HOUR);
    storeOrder(created.id, 'corrective', null, renewed);
  }
  return { id: created.id as string, end: renewed };
}
const quantiles = (beta: number, eta: number, count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      eta * (-Math.log(1 - (index + 0.7) / (count + 0.4))) ** (1 / beta)
  );
const lives = (failures: number[], suspensions: number[]) => [
  ...failures.map((time) => ({ time, failed: true })),
  ...suspensions.map((time) => ({ time, failed: false })),
];

describe('Weibull life analysis', () => {
  it('traces lives from completed orders, with renewals and the open end as suspensions', async () => {
    const start = fixture.now();
    const pump = await asset('Pump 1');
    // Fails after 100 h, repaired 5 h later.
    fixture.advance(100 * HOUR);
    await work(pump.id, { maintenanceType: 'corrective' }, 2, 3);
    // A preventive replacement starts 210 h after that repair: a suspension.
    fixture.advance(200 * HOUR);
    await work(pump.id, { maintenanceType: 'preventive' }, 10, 5);
    // A leak 150 h after the replacement.
    fixture.advance(150 * HOUR);
    await work(
      pump.id,
      { maintenanceType: 'corrective', problemCode: 'LEAK' },
      1,
      1
    );
    // A failure 100 h later, and a second report while it is still being repaired.
    fixture.advance(100 * HOUR);
    const first = await post('/work-orders', {
      title: 'Seized',
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    const started = await move(first, 'in_progress', 1);
    fixture.advance(HOUR);
    const second = await post('/work-orders', {
      title: 'Still seized',
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    await move(started, 'completed', 1);
    await move(await move(second, 'in_progress', 1), 'completed', 2);
    // Inspections, open and cancelled work and other assets are not life events.
    await work(pump.id, { maintenanceType: 'inspection' }, 1, 1);
    await post('/work-orders', {
      title: 'Open',
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    const cancelled = await post('/work-orders', {
      title: 'False alarm',
      assetId: pump.id,
      maintenanceType: 'corrective',
    });
    await move(cancelled, 'cancelled', 0);
    const fan = await asset('Fan', 'Fan');
    await work(fan.id, { maintenanceType: 'corrective' }, 1, 1);
    fixture.advance(700 * HOUR - (fixture.now() - start));

    const report = await weibull(
      `assetId=${pump.id}&preventiveCost=100&correctiveCost=1000`
    );
    expect(report.scope).toEqual({
      assetId: pump.id,
      equipmentType: null,
      problemCode: null,
      assets: 1,
    });
    // The default window is the three years (1096 days) before now.
    expect(report.window).toEqual({
      since: iso(fixture.now() - 1096 * 86400000),
      until: iso(fixture.now()),
    });
    // Lives: failures 100, 150, 100; suspensions 210 and 700 - 578 = 122; the
    // overlapping report has no life of its own.
    expect(report.data).toEqual({
      failures: 3,
      suspensions: 2,
      excluded: 1,
      ordersRead: 5,
      truncated: false,
    });
    const expected = analyzeLife(lives([100, 150, 100], [210, 122]));
    if (expected.status !== 'fitted') throw new Error('expected a fit');
    expect(report.status).toBe('fitted');
    expect(report.headline).toEqual({
      method: 'median-rank-regression',
      beta: expect.closeTo(expected.beta, 4),
      eta: expect.closeTo(expected.eta, 2),
    });
    expect(report.regression!.rSquared).toBeCloseTo(
      expected.regression.rSquared,
      4
    );
    expect(report.likelihood!.beta).toBeCloseTo(expected.likelihood!.beta, 4);
    expect(report.pattern).toBe('wear-out');
    expect(report.derived!.mttfHours).toBeCloseTo(expected.mttf, 2);
    expect(report.derived!.b10Hours).toBeCloseTo(expected.b10, 2);
    expect(report.derived!.survival.map((row) => row.hours)).toEqual([
      168, 720, 2160, 8760,
    ]);
    expect(report.derived!.survival[3].percent).toBe(0);
    expect(report.interpretation).toMatch(/^β 4\.61 is above 1/);
    expect(report.interpretation).toContain('(B10 life)');
    expect(report.interpretation).toContain('median-rank regression');
    // Three failures at two distinct lives do not make a straight line.
    expect(report.interpretation).toContain('not a straight line (R² 0.69)');
    const plan = optimalReplacement(expected.beta, expected.eta, {
      preventive: 100,
      corrective: 1000,
    });
    if (!plan.recommended) throw new Error('expected an interval');
    expect(report.interval).toEqual({
      recommended: true,
      reason: null,
      hours: expect.closeTo(plan.interval, 1),
      days: expect.closeTo(plan.interval / 24, 1),
      costRate: expect.closeTo(plan.costRate, 4),
      runToFailureCostRate: expect.closeTo(plan.runToFailureCostRate, 4),
      savingPercent: expect.closeTo(plan.savingPercent, 0),
    });
    expect(report.plot).toEqual({
      points: [
        { hours: 100, unreliability: expect.any(Number) },
        { hours: 100, unreliability: expect.any(Number) },
        { hours: 150, unreliability: expect.any(Number) },
      ],
      truncated: false,
    });

    // For one failure mode, failures of other modes end lives as suspensions.
    const leak = await weibull(`assetId=${pump.id}&problemCode=leak`);
    expect(leak.scope.problemCode).toBe('LEAK');
    expect(leak.data).toMatchObject({
      failures: 1,
      suspensions: 4,
      excluded: 1,
    });
    expect(leak).toMatchObject({
      status: 'insufficient-data',
      regression: null,
      likelihood: null,
      headline: null,
      derived: null,
      pattern: null,
      interval: null,
      plot: { points: [], truncated: false },
    });
    expect(leak.interpretation).toMatch(
      /^1 failure with a measurable life found; a Weibull fit needs at least 3/
    );
    // A window that starts after the first repair traces lives from its start.
    const late = await weibull(
      `assetId=${pump.id}&since=${encodeURIComponent(iso(start + 200 * HOUR))}`
    );
    expect(late.data).toMatchObject({ failures: 2, suspensions: 2 });
  });

  it('pools one equipment type and leaves retired assets without an open-ended life', async () => {
    const start = Date.parse('2025-01-01T00:00:00.000Z');
    const first = await history('Pump A', start, [400, 520]);
    const second = await history('Pump B', start, [610, 300, 450]);
    const retired = await history('Pump C', start, [380]);
    const current = await data(fixture.request('/assets/' + retired.id));
    await data(
      fixture.request('/assets/' + retired.id, {
        method: 'PATCH',
        body: { status: 'retired', version: current.version },
      })
    );
    await history('Fan', start, [10, 20, 30]).then(({ id }) =>
      fixture.db
        .prepare("UPDATE assets SET equipment_type = 'Fan' WHERE id = ?")
        .run(id)
    );
    // A preventive order carrying a problem code is a failure, as in the Pareto.
    // Orders completed before start times were recorded stop at completion.
    storeOrder(first.id, 'preventive', 'VIB', first.end + 200 * HOUR);
    fixture.db
      .prepare(
        "UPDATE work_orders SET started_at = NULL WHERE problem_code = 'VIB'"
      )
      .run();
    const until = Date.parse('2026-06-01T00:00:00.000Z');
    const report = await weibull(
      `equipmentType=Pump&until=${iso(until)}&ages=100,1000.5`
    );
    expect(report.scope).toEqual({
      assetId: null,
      equipmentType: 'Pump',
      problemCode: null,
      assets: 3,
    });
    expect(report.data).toMatchObject({
      failures: 7,
      suspensions: 2,
      excluded: 0,
      ordersRead: 7,
    });
    const expected = analyzeLife(
      lives(
        [400, 520, 200, 610, 300, 450, 380],
        [(until - first.end) / HOUR - 200, (until - second.end) / HOUR]
      )
    );
    if (expected.status !== 'fitted') throw new Error('expected a fit');
    expect(report.headline!.beta).toBeCloseTo(expected.beta, 4);
    expect(report.derived!.survival).toEqual([
      { hours: 100, percent: expect.any(Number) },
      { hours: 1000.5, percent: expect.any(Number) },
    ]);
    // Without costs there is no interval; with them, the plan is per asset.
    expect(report.interval).toBeNull();
    const priced = await weibull(
      `equipmentType=Pump&until=${iso(until)}&preventiveCost=50&correctiveCost=40`
    );
    expect(priced.interval).toEqual({
      recommended: false,
      reason:
        'A failure costs no more than a planned replacement, so running to failure is cheapest.',
      hours: null,
      days: null,
      costRate: null,
      runToFailureCostRate: expect.any(Number),
      savingPercent: null,
    });
    // An equipment type without assets has no lives at all.
    const none = await weibull('equipmentType=Turbine');
    expect(none.scope.assets).toBe(0);
    expect(none.data).toMatchObject({ failures: 0, ordersRead: 0 });
    expect(none.interpretation).toMatch(/^0 failures with a measurable life/);
  });

  it('names the failure pattern and the estimator in plain language', async () => {
    const start = Date.parse('2024-01-01T00:00:00.000Z');
    const run = async (name: string, values: number[], query = '') => {
      const { id, end } = await history(name, start, values);
      return weibull(`assetId=${id}&until=${iso(end)}${query}`);
    };
    const infant = await run('Infant', [1, 2, 5, 30, 200, 900]);
    expect(infant.pattern).toBe('infant-mortality');
    expect(infant.interpretation).toMatch(
      /below 1: the failure rate falls with age/
    );
    const random = await run(
      'Random',
      quantiles(0.98, 100, 6),
      '&preventiveCost=10&correctiveCost=100'
    );
    expect(random.headline!.beta).toBeCloseTo(0.98, 4);
    expect(random.regression!.rSquared).toBe(1);
    expect(random.pattern).toBe('random');
    expect(random.interpretation).toMatch(/close to 1: failures arrive/);
    expect(random.interpretation).not.toContain('straight line');
    expect(random.interval).toMatchObject({
      recommended: false,
      reason: expect.stringMatching(/^Replacing on age pays only for wear-out/),
    });
    // At the edge of random failure no interval is offered, however dear a failure.
    const edge = await run(
      'Edge',
      quantiles(1.04, 1000, 6),
      '&preventiveCost=1&correctiveCost=1000'
    );
    expect(edge.pattern).toBe('random');
    expect(edge.interval).toMatchObject({
      recommended: false,
      hours: null,
      reason: expect.stringMatching(/^Replacing on age pays only for wear-out/),
    });
    const wearOut = await run(
      'Worn',
      quantiles(3, 400, 12),
      '&preventiveCost=10&correctiveCost=11'
    );
    expect(wearOut.headline!.method).toBe('maximum-likelihood');
    expect(wearOut.interpretation).toContain(
      'Estimated by maximum likelihood from 12 failures.'
    );
    expect(wearOut.interval).toMatchObject({
      recommended: false,
      reason:
        'Replacing on age would save less than 1% over running to failure.',
    });
    const identical = await run('Batch', [10, 10, 10]);
    expect(identical.status).toBe('insufficient-data');
    expect(identical.interpretation).toMatch(
      /^The 3 failures came after the same, or almost the same, time in service/
    );
  });

  it('reports no fit or interval for lives without spread, and no interval under an hour', async () => {
    // A site-wide event: pumps registered together each logged a failure seconds apart.
    const start = fixture.now() - 1100 * HOUR;
    for (const count of [3, 12]) {
      const type = 'Booster ' + count;
      for (let index = 0; index < count; index += 1) {
        const pump = await asset(`${type} #${index}`, type);
        fixture.db
          .prepare('UPDATE assets SET created_at = ? WHERE id = ?')
          .run(iso(start), pump.id);
        storeOrder(
          pump.id,
          'corrective',
          null,
          start + 1000 * HOUR + index * 5000,
          start + 1001 * HOUR
        );
      }
      const report = await weibull(
        `equipmentType=${encodeURIComponent(type)}&since=${iso(start)}&until=${iso(start + 1002 * HOUR)}&preventiveCost=100&correctiveCost=1000`
      );
      expect(report).toMatchObject({
        status: 'insufficient-data',
        headline: null,
        regression: null,
        likelihood: null,
        derived: null,
        pattern: null,
        interval: null,
        data: { failures: count },
      });
      expect(report.interpretation).toMatch(
        new RegExp(
          `^The ${count} failures came after the same, or almost the same, time in service`
        )
      );
    }
    // A millisecond, an hour and over two years: no single failure mode spreads so far.
    const spread = await history(
      'Mixed',
      Date.parse('2023-01-01T00:00:00.000Z'),
      [1 / HOUR, 1, 20000]
    );
    const mixed = await weibull(
      `assetId=${spread.id}&until=${iso(spread.end)}&preventiveCost=1&correctiveCost=10`
    );
    expect(mixed).toMatchObject({
      status: 'insufficient-data',
      headline: null,
      interval: null,
    });
    expect(mixed.interpretation).toMatch(
      /^The lives of the 3 failures spread over so many orders of magnitude that the shape β would be below 0\.1/
    );
    // The cheapest age would be minutes: no schedule can follow it.
    const { id, end } = await history(
      'Fragile',
      Date.parse('2024-01-01T00:00:00.000Z'),
      quantiles(1.2, 1000, 6)
    );
    const report = await weibull(
      `assetId=${id}&until=${iso(end)}&preventiveCost=0.001&correctiveCost=1000000000`
    );
    expect(report.pattern).toBe('wear-out');
    expect(report.interval).toMatchObject({
      recommended: false,
      hours: null,
      reason: expect.stringMatching(
        /^The cheapest replacement age is under 1 hour/
      ),
    });
  });

  it('bounds the orders read and the probability plot', async () => {
    const start = Date.parse('2024-01-01T00:00:00.000Z');
    const { id } = await history('Busy', start, []);
    const insert = fixture.db.prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, started_at, completed_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', 'completed', 'corrective', ?, ?, 1, ?, ?)"
    );
    fixture.db.exec('BEGIN');
    for (let index = 1; index <= LIFE_ORDER_LIMIT + 1; index += 1) {
      const at = iso(start + index * HOUR + (index % 7) * 60000);
      insert.run(randomUUID(), fixture.alice.id, id, at, at, at, at);
    }
    fixture.db.exec('COMMIT');
    const report = await weibull(`assetId=${id}`);
    expect(report.data).toMatchObject({
      ordersRead: LIFE_ORDER_LIMIT,
      truncated: true,
    });
    // The oldest order is left out, so lives are traced from the oldest one read.
    expect(report.window.since).toBe(iso(start + 2 * HOUR + 2 * 60000));
    expect(report.data.failures).toBe(LIFE_ORDER_LIMIT - 1);
    expect(report.plot.points).toHaveLength(WEIBULL_PLOT_POINTS);
    expect(report.plot.truncated).toBe(true);
    const hours = report.plot.points.map((point) => point.hours);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
  });

  it('validates the scope, window, costs and ages', async () => {
    const pump = await asset('Pump 1');
    const now = fixture.now();
    for (const query of [
      '',
      `assetId=${pump.id}&equipmentType=Pump`,
      'equipmentType=',
      `assetId=${pump.id}&preventiveCost=10`,
      `assetId=${pump.id}&preventiveCost=0&correctiveCost=10`,
      `assetId=${pump.id}&preventiveCost=x&correctiveCost=10`,
      `assetId=${pump.id}&problemCode=a`,
      `assetId=${pump.id}&ages=0`,
      `assetId=${pump.id}&ages=1,2,3,4,5,6,7`,
      `assetId=${pump.id}&ages=-5`,
      `assetId=${pump.id}&ages=2000000`,
      `assetId=${pump.id}&since=yesterday`,
      `assetId=${pump.id}&unknown=1`,
      'assetId=not-a-uuid',
    ]) {
      const response = await fixture.request('/reliability/weibull?' + query);
      expect(response.status, query).toBe(400);
      expect((await response.json()).error.code, query).toBe(
        'VALIDATION_ERROR'
      );
    }
    for (const [since, until] of [
      [now - HOUR, now - 2 * HOUR],
      [now - 3654 * 86400000, now],
      [now - HOUR, now + 3600000],
    ]) {
      const response = await fixture.request(
        `/reliability/weibull?assetId=${pump.id}&since=${iso(since)}&until=${iso(until)}`
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_DATE_RANGE');
    }
    expect(
      (
        await weibull(
          `assetId=${pump.id}&since=${iso(now - 3653 * 86400000)}&until=${iso(now)}`
        )
      ).status
    ).toBe('insufficient-data');
    // Created after the window ends: no life to analyse.
    const early = await weibull(`assetId=${pump.id}&until=${iso(now - HOUR)}`);
    expect(early.scope.assets).toBe(0);
  });

  it('keeps accounts apart and requires the work-orders:read scope', async () => {
    const { id } = await history(
      'Private pump',
      Date.parse('2026-01-01T00:00:00.000Z'),
      [100, 200, 300]
    );
    expect((await weibull(`assetId=${id}`)).data.failures).toBe(3);
    const foreign = await fixture.request(
      `/reliability/weibull?assetId=${id}`,
      {
        cookie: fixture.bob.cookie,
      }
    );
    expect(foreign.status).toBe(404);
    const pooled = await weibull('equipmentType=Pump', fixture.bob.cookie);
    expect(pooled.scope.assets).toBe(0);
    expect(pooled.data.ordersRead).toBe(0);
    const mint = async (scopes: string[]) =>
      (
        await post('/auth/tokens', {
          name: scopes.join(' '),
          password: 'Test-only-password-2026',
          scopes,
          expiresInDays: 1,
        })
      ).secret as string;
    const as = (secret: string) =>
      fixture.request(`/reliability/weibull?assetId=${id}`, {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + secret },
      });
    const denied = await as(await mint(['assets:read', 'work-orders:write']));
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('INSUFFICIENT_SCOPE');
    const allowed = await as(await mint(['work-orders:read']));
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.data.failures).toBe(3);
  });
});
