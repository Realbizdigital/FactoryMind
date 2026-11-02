// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { analyzeLife, optimalReplacement } from '@/lib/weibull';
import {
  asset,
  data,
  fixture,
  history,
  HOUR,
  iso,
  lives,
  move,
  post,
  quantiles,
  setupWeibullFixture,
  storeOrder,
  weibull,
  work,
} from './weibull.fixtures';

setupWeibullFixture();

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
});
