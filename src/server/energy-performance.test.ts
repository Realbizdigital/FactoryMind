// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studentTQuantile } from '@/lib/regression';
import { backendFixture } from '@/test/backend-fixtures';
import { energyFiltersSchema } from './contracts';
import { ENERGY_RATE, energyPerformance } from './operations';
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
const dayOf = (time: number) => iso(time).slice(0, 10);

function asset(name: string, userId = fixture.alice.id) {
  const id = randomUUID();
  const stamp = iso(fixture.now() - 365 * DAY);
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, 'Press', '', 'active', 1, ?, ?)"
    )
    .run(id, userId, name, stamp, stamp);
  return id;
}
/** Stored telemetry for an asset, as ingestion would keep it. */
function samples(
  assetId: string,
  rows: { at: number; readings: Record<string, number> }[]
) {
  const insert = fixture.db.prepare(
    'INSERT INTO telemetry (id, user_id, asset_id, recorded_at, received_at, readings_json) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, ?, ?, ?)'
  );
  fixture.db.exec('BEGIN');
  for (const row of rows)
    insert.run(
      randomUUID(),
      assetId,
      assetId,
      iso(row.at),
      iso(row.at),
      JSON.stringify(row.readings)
    );
  fixture.db.exec('COMMIT');
}
/** A production run with this many good units (and as many in total). */
function run(assetId: string, start: number, end: number, good: number) {
  fixture.db
    .prepare(
      "INSERT INTO production_runs (id, user_id, asset_id, started_at, ended_at, planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count, downtime_json, notes, version, created_at, updated_at) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, ?, ?, ?, 0, 1, ?, ?, '[]', '', 1, ?, ?)"
    )
    .run(
      randomUUID(),
      assetId,
      assetId,
      iso(start),
      iso(end),
      (end - start) / 60000,
      good,
      good,
      iso(start),
      iso(end)
    );
}
const analyse = (query: Record<string, string>, userId = fixture.alice.id) =>
  energyPerformance(
    fixture.db,
    userId,
    userId,
    energyFiltersSchema.parse(query),
    fixture.now()
  );

// The fixture's clock reads 2026-10-28T00:00Z, so by default the reporting period is
// 30 September to 27 October and the baseline the 56 days from 5 August.
const start = Date.parse('2026-08-05T00:00:00.000Z');
const cycle = [100, 100, 200, 200, 300, 300, 400, 400];
const unitsOn = (day: number) => cycle[day % 8];
/**
 * Baseline days use 50 + 0.5·units kWh, ±2 kWh in pairs of equal output, so least
 * squares returns exactly b₀ = 50 and b₁ = 0.5; reporting days use 10% less.
 */
const energyOn = (day: number) => {
  const model = 50 + 0.5 * unitsOn(day);
  return day < 56 ? model + (day % 2 ? -2 : 2) : 0.9 * model;
};
/** The compressor's counter restarts from 0 at noon on Sunday 4 October, day 60. */
const RESET = start + 60 * DAY + 12 * HOUR;

/**
 * A press whose meter takes all but 30 kWh a day, which a compressor's meter takes, both
 * read hourly as cumulative counters, and the press's day shift 06:00-14:00.
 */
function plant() {
  const press = asset('Press A');
  const compressor = asset('Compressor');
  const hourly = (offset: number, share: (day: number) => number) =>
    Array.from({ length: 84 * 24 + 1 }, (_, hour) => {
      const day = Math.floor(hour / 24);
      let total = offset;
      for (let past = 0; past < day; past += 1) total += share(past);
      if (day < 84) total += (share(day) * (hour % 24)) / 24;
      return { at: start + hour * HOUR, value: total };
    });
  samples(
    press,
    hourly(1000, (day) => energyOn(day) - 30).map(({ at, value }) => ({
      at,
      readings: { energy_kwh: value, temperature: 40 },
    }))
  );
  let restart = 0;
  samples(
    compressor,
    hourly(5000, () => 30).map(({ at, value }) => {
      if (at === RESET) restart = value;
      return { at, readings: { energy_kwh: value - restart } };
    })
  );
  for (let day = 0; day < 84; day += 1)
    run(
      press,
      start + day * DAY + 6 * HOUR,
      start + day * DAY + 14 * HOUR,
      unitsOn(day)
    );
  // A test run on the compressor: output only when the compressor's runs count.
  run(compressor, start + 3 * DAY, start + 3 * DAY + HOUR, 999);
  return { press, compressor };
}

describe('energy performance', () => {
  it('compares the reporting period with a baseline model of energy against output', () => {
    const { press, compressor } = plant();
    const report = analyse({
      assetIds: `${press},${compressor}`,
      outputAssetIds: press,
      metric: 'energy_kwh',
    });
    expect(report.parameters).toEqual({
      assetIds: [press, compressor],
      outputAssetIds: [press],
      metric: 'energy_kwh',
      measure: 'counter',
      confidence: 0.95,
      baseline: { start: '2026-08-05', end: '2026-09-29', days: 56 },
      reporting: { start: '2026-09-30', end: '2026-10-27', days: 28 },
    });
    expect(report.data).toEqual({
      assets: [
        {
          assetId: press,
          name: 'Press A',
          readings: 2017,
          resets: 0,
          gaps: 0,
        },
        {
          assetId: compressor,
          name: 'Compressor',
          readings: 2017,
          resets: 1,
          gaps: 0,
        },
      ],
      output: [{ assetId: press, name: 'Press A', runs: 84 }],
      maximumGapHours: 26,
    });
    expect(report.status).toBe('fitted');
    expect(report.reason).toBeNull();
    // s² = 56 · 2² / 54; Sxx = 56 · 12,500 about the mean of 250 good units.
    const s = Math.sqrt(224 / 54);
    expect(report.model).toEqual({
      days: 56,
      degreesOfFreedom: 54,
      intercept: {
        estimate: 50,
        standardError: expect.closeTo(
          s * Math.sqrt(1 / 56 + 250 ** 2 / 700000),
          3
        ),
        tStatistic: expect.any(Number),
        pValue: expect.any(Number),
      },
      slope: {
        estimate: 0.5,
        standardError: expect.closeTo(s / Math.sqrt(700000), 6),
        tStatistic: expect.closeTo(0.5 / (s / Math.sqrt(700000)), 2),
        pValue: expect.closeTo(0, 10),
      },
      rSquared: expect.closeTo(1 - 224 / (0.25 * 700000 + 224), 4),
      residualStandardError: expect.closeTo(s, 3),
      production: { minimum: 100, maximum: 400, mean: 250 },
    });
    expect(report.baseline).toEqual({
      days: 56,
      energy: 56 * 50 + 0.5 * 14000,
      goodUnits: 14000,
      energyPerUnit: 0.7,
      flagged: { above: 0, below: 0 },
    });

    const day = (date: string) =>
      report.daily.find((value) => value.date === date)!;
    const spread =
      studentTQuantile(0.975, 54) *
      s *
      Math.sqrt(1 + 1 / 56 + 150 ** 2 / 700000);
    expect(day('2026-08-05')).toEqual({
      date: '2026-08-05',
      period: 'baseline',
      coverage: 1,
      energy: 102,
      goodUnits: 100,
      energyPerUnit: 1.02,
      expected: 100,
      lower: expect.closeTo(100 - spread, 3),
      upper: expect.closeTo(100 + spread, 3),
      flag: null,
      cusum: 2,
      extrapolated: false,
    });
    expect(day('2026-09-29').cusum).toBe(0);
    // The reset on 4 October leaves an hour of the compressor's day unmeasured.
    expect(day('2026-10-04')).toMatchObject({
      period: 'reporting',
      coverage: expect.closeTo(23 / 24, 4),
      energy: null,
      goodUnits: 300,
      expected: null,
      cusum: null,
    });
    expect(day('2026-09-30')).toMatchObject({
      energy: 90,
      expected: 100,
      flag: 'below',
      cusum: -10,
    });
    expect(report.daily).toHaveLength(84);

    let expected = 0;
    let units = 0;
    for (let index = 56; index < 84; index += 1)
      if (index !== 60) {
        expected += 50 + 0.5 * unitsOn(index);
        units += unitsOn(index);
      }
    expect(report.reporting).toMatchObject({
      days: 27,
      goodUnits: units,
      energy: expect.closeTo(0.9 * expected, 3),
      expected: expect.closeTo(expected, 3),
      savings: expect.closeTo(0.1 * expected, 3),
      savingsPercent: 10,
      flagged: { above: 0, below: 27 },
      extrapolated: 0,
    });
    expect(report.reporting.savingsLower).toBeGreaterThan(0);
    expect(day('2026-10-27').cusum).toBeCloseTo(-0.1 * expected, 3);

    // Wednesday 5 August starts the baseline in the week of Monday 3 August.
    expect(report.weekly[0]).toEqual({
      start: '2026-08-03',
      period: 'baseline',
      days: 5,
      energy: 102 + 98 + 152 + 148 + 202,
      goodUnits: 900,
      energyPerUnit: 0.78,
      expected: 700,
    });
    expect(
      report.weekly
        .filter((week) => week.period === 'reporting')
        .map((week) => [week.start, week.days])
    ).toEqual([
      ['2026-09-28', 4],
      ['2026-10-05', 7],
      ['2026-10-12', 7],
      ['2026-10-19', 7],
      ['2026-10-26', 2],
    ]);
    expect(report.interpretation).toContain(
      'daily energy = 50 + 0.5 × good units'
    );
    expect(report.interpretation).toContain(', so performance has changed.');
    expect(report.interpretation).toContain(
      '27 days used less than the 95% prediction interval allows.'
    );

    // By default the compressor's own runs count as output too.
    const both = analyse({
      assetIds: `${press},${compressor}`,
      metric: 'energy_kwh',
    });
    expect(both.parameters.outputAssetIds).toEqual([press, compressor]);
    expect(both.data.output[1].runs).toBe(1);
    expect(both.baseline.goodUnits).toBe(14999);
  });

  it('integrates power samples and spreads runs across midnight', () => {
    const oven = asset('Oven');
    const base = Date.parse('2026-10-01T00:00:00.000Z');
    // 10 kW sampled every half hour for 12 days, silent for 3 hours on 6 October.
    const silence = [base + 5 * DAY + 9 * HOUR, base + 5 * DAY + 12 * HOUR];
    samples(
      oven,
      Array.from({ length: 12 * 48 + 1 }, (_, index) => base + index * 1800000)
        .filter((at) => at <= silence[0] || at >= silence[1])
        .map((at) => ({ at, readings: { power_kw: 10 } }))
    );
    // A night shift from 22:00 on 1 October to 06:00 on 2 October.
    run(oven, base + 22 * HOUR, base + DAY + 6 * HOUR, 80);
    const report = analyse({
      assetIds: oven,
      metric: 'power_kw',
      measure: 'power',
      baselineStart: '2026-10-01',
      baselineEnd: '2026-10-10',
      reportingStart: '2026-10-11',
      reportingEnd: '2026-10-12',
      confidence: '0.9',
    });
    expect(report.data).toMatchObject({
      assets: [{ readings: 572, resets: 0, gaps: 1 }],
      output: [{ runs: 1 }],
      maximumGapHours: 2,
    });
    expect(report.daily.slice(0, 2)).toMatchObject([
      { energy: 240, goodUnits: 20, energyPerUnit: 12 },
      { energy: 240, goodUnits: 60, energyPerUnit: 4 },
    ]);
    expect(report.daily[5]).toMatchObject({
      date: '2026-10-06',
      coverage: 0.875,
      energy: null,
    });
    // Nine measured baseline days are one short of a model.
    expect(report).toMatchObject({
      status: 'insufficient-data',
      reason: 'too-few-days',
      model: null,
      baseline: { days: 9 },
      reporting: { days: 2, energy: 480, expected: null, savings: null },
    });
    expect(report.interpretation).toBe(
      '9 baseline days of 10 had readings covering all 24 hours on every asset; a baseline model needs at least 10. Readings more than 2 hours apart left 1 gap unmeasured. Check the metric name and measure, or choose a baseline with continuous readings.'
    );
  });

  it('reads a weak model, a difference within chance and output beyond the baseline', () => {
    const kiln = asset('Kiln');
    const base = Date.parse('2026-10-01T00:00:00.000Z');
    // Read at midnight: 100 kWh a day plus 0.2 per unit, buried in ±40 kWh of noise.
    const units = [100, 200, 300, 400, 100, 200, 300, 400, 250, 250, 500, 0, 0];
    const used = units.map((value, day) =>
      day < 10 ? 100 + 0.2 * value + (day % 3 ? 40 : -80) : day < 11 ? 215 : 110
    );
    let total = 0;
    samples(
      kiln,
      [0, ...used].map((value, day) => {
        total += value;
        return { at: base + day * DAY, readings: { kwh: total } };
      })
    );
    units.forEach((value, day) => {
      if (value)
        run(kiln, base + day * DAY + HOUR, base + day * DAY + 9 * HOUR, value);
    });
    const period = (reportingStart: string, reportingEnd: string) =>
      analyse({
        assetIds: kiln,
        metric: 'kwh',
        baselineStart: '2026-10-01',
        baselineEnd: '2026-10-10',
        reportingStart,
        reportingEnd,
      });
    const busy = period('2026-10-11', '2026-10-12');
    expect(busy.status).toBe('fitted');
    expect(busy.model!.rSquared).toBeLessThan(0.75);
    expect(busy.reporting).toMatchObject({
      days: 2,
      goodUnits: 500,
      extrapolated: 2,
      flagged: { above: 0, below: 0 },
    });
    expect(busy.reporting.savings).toBeLessThan(0);
    expect(busy.reporting.savingsLower).toBeLessThan(0);
    expect(busy.reporting.savingsUpper).toBeGreaterThan(0);
    expect(busy.interpretation).toContain(
      'R² is below 0.75 or the slope is not significant at 5%'
    );
    expect(busy.interpretation).toMatch(/more than expected \(\d/);
    expect(busy.interpretation).toContain(
      'that range includes 0, so the difference may be chance.'
    );
    expect(busy.interpretation).toContain(
      "2 days produced outside the baseline's 100-400 good units a day, where the model extrapolates."
    );
    // Idle days have no energy per unit.
    const idle = period('2026-10-12', '2026-10-13');
    expect(idle.reporting).toMatchObject({ goodUnits: 0, energyPerUnit: null });
    expect(idle.interpretation).toContain('for 0 good units, against');
  });

  it('explains baselines it cannot model', () => {
    const { press, compressor } = plant();
    const silent = asset('Spare meter');
    const missing = analyse({
      assetIds: `${press},${silent}`,
      metric: 'energy_kwh',
    });
    expect(missing).toMatchObject({
      status: 'insufficient-data',
      baseline: { days: 0 },
      data: { assets: [{ readings: 2017 }, { readings: 0 }] },
    });
    expect(missing.interpretation).toContain(
      'No counter readings named energy_kwh were found for Spare meter.'
    );
    // The compressor's output never varies: one test run, and nothing else, in the baseline.
    const flat = analyse({
      assetIds: press,
      outputAssetIds: silent,
      metric: 'energy_kwh',
    });
    expect(flat).toMatchObject({
      status: 'insufficient-data',
      reason: 'no-production-variation',
      baseline: { days: 56, goodUnits: 0, energyPerUnit: null },
    });
    expect(flat.interpretation).toBe(
      'Good units were the same on every measured baseline day (0 a day), so production cannot explain the energy used. Record production runs for Spare meter, or choose a baseline in which output varied.'
    );
    // A reporting period without whole days of readings has nothing to compare.
    const today = analyse({
      assetIds: `${press},${compressor}`,
      outputAssetIds: press,
      metric: 'energy_kwh',
      baselineStart: '2026-08-05',
      baselineEnd: '2026-09-29',
      reportingStart: '2026-10-28',
      reportingEnd: '2026-10-28',
    });
    expect(today).toMatchObject({
      status: 'fitted',
      reporting: { days: 0, savings: null },
    });
    expect(today.interpretation).toContain('there is nothing to compare yet');
    expect(today.interpretation).toContain(
      '1 counter reset left the stretch across each unmeasured.'
    );
  });

  it('refuses foreign assets and periods out of range', () => {
    const own = asset('Press A');
    const foreign = asset('Bob press', fixture.bob.id);
    expect(() => analyse({ assetIds: foreign, metric: 'kwh' })).toThrow(
      expect.objectContaining({ status: 404 })
    );
    expect(() =>
      analyse({ assetIds: own, outputAssetIds: foreign, metric: 'kwh' })
    ).toThrow(expect.objectContaining({ status: 404 }));
    expect(() =>
      analyse({ assetIds: foreign, metric: 'kwh' }, fixture.bob.id)
    ).not.toThrow();
    for (const period of [
      // Ends after today.
      { reportingEnd: '2026-10-29' },
      // A baseline of 9 days, or of 367.
      { baselineStart: '2026-09-22' },
      { baselineStart: '2025-09-28' },
      // A reporting period of 367 days.
      { reportingStart: '2025-10-26' },
      // Backwards, or overlapping the baseline.
      { reportingStart: '2026-10-28', reportingEnd: '2026-10-27' },
      { baselineEnd: '2026-09-30' },
      // 733 days from the baseline start to the reporting end.
      {
        baselineStart: '2024-10-26',
        baselineEnd: '2024-11-30',
        reportingStart: '2026-10-01',
        reportingEnd: '2026-10-28',
      },
    ] as Record<string, string>[]) {
      let error: unknown;
      try {
        analyse({ assetIds: own, metric: 'kwh', ...period });
      } catch (cause) {
        error = cause;
      }
      expect(error, JSON.stringify(period)).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INVALID_DATE_RANGE');
    }
    // 732 days is the longest span, and today the latest reporting day.
    expect(
      analyse({
        assetIds: own,
        metric: 'kwh',
        baselineStart: '2024-10-27',
        baselineEnd: '2024-11-30',
        reportingStart: '2026-10-01',
        reportingEnd: '2026-10-28',
      }).parameters.baseline.days
    ).toBe(35);
  });

  it('validates the asset lists, metric, measure and confidence', () => {
    const id = randomUUID();
    for (const query of [
      {},
      { assetIds: id },
      { assetIds: '', metric: 'kwh' },
      { assetIds: 'not-a-uuid', metric: 'kwh' },
      { assetIds: `${id},${id}`, metric: 'kwh' },
      {
        assetIds: Array.from({ length: 21 }, () => randomUUID()).join(','),
        metric: 'kwh',
      },
      { assetIds: id, outputAssetIds: '', metric: 'kwh' },
      { assetIds: id, metric: ' ' },
      { assetIds: id, metric: 'kwh', measure: 'energy' },
      { assetIds: id, metric: 'kwh', confidence: '0.8' },
      { assetIds: id, metric: 'kwh', baselineStart: '2026-02-30' },
      { assetIds: id, metric: 'kwh', since: '2026-01-01' },
    ])
      expect(
        energyFiltersSchema.safeParse(query).success,
        JSON.stringify(query)
      ).toBe(false);
    expect(
      energyFiltersSchema.parse({
        assetIds: Array.from({ length: 20 }, () => randomUUID()).join(','),
        metric: ' kwh ',
      })
    ).toMatchObject({ metric: 'kwh', measure: 'counter', confidence: 0.95 });
  });
});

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
