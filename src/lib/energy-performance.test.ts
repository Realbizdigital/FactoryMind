import { describe, expect, it } from 'vitest';
import {
  analyseEnergy,
  DAY_MS,
  MAXIMUM_GAP_HOURS,
  meterEnergy,
  MINIMUM_BASELINE_DAYS,
  spreadOverDays,
  weekStart,
  type DayInput,
} from './energy-performance';
import {
  fitLine,
  studentTQuantile,
  totalPredictionInterval,
} from './regression';

const HOUR = 3600000;
const midnight = Date.parse('2026-09-07T00:00:00.000Z');
const at = (hours: number) => midnight + hours * HOUR;
const reading = (hours: number, value: number) => ({ at: at(hours), value });

describe('energy from a cumulative counter', () => {
  it('takes the rise between readings and skips resets and long gaps', () => {
    const result = meterEnergy(
      [
        reading(0, 1000),
        reading(6, 1060),
        // Out of order and duplicated: sorted, and the larger value kept.
        reading(18, 1150),
        reading(12, 1100),
        reading(12, 1099),
        // The meter is replaced: the stretch across the drop is unmeasured and counting
        // resumes from the new reading.
        reading(24, 5),
        reading(30, 65),
        // Two days without a reading: too long to spread over the days it spans.
        reading(30 + 27, 400),
        reading(30 + 28, 410),
      ],
      'counter'
    );
    expect(result).toEqual({
      spans: [
        { start: at(0), end: at(6), energy: 60 },
        { start: at(6), end: at(12), energy: 40 },
        { start: at(12), end: at(18), energy: 50 },
        { start: at(24), end: at(30), energy: 60 },
        { start: at(57), end: at(58), energy: 10 },
      ],
      resets: 1,
      gaps: 1,
    });
  });

  it('spreads a daily reading over the days it spans, up to 26 hours apart', () => {
    expect(MAXIMUM_GAP_HOURS.counter).toBe(26);
    const result = meterEnergy(
      [reading(8, 0), reading(8 + 26, 260), reading(8 + 26 + 26.5, 300)],
      'counter'
    );
    expect(result.spans).toEqual([{ start: at(8), end: at(34), energy: 260 }]);
    expect(result.gaps).toBe(1);
    expect(meterEnergy([reading(0, 5)], 'counter')).toEqual({
      spans: [],
      resets: 0,
      gaps: 0,
    });
  });
});

describe('energy from power samples', () => {
  it('integrates kW over hours by the trapezoidal rule', () => {
    const result = meterEnergy(
      [
        reading(0, 10),
        reading(0.5, 30),
        // Two samples at one instant are averaged.
        reading(1, 20),
        reading(1, 40),
        reading(2, 10),
        // A three-hour silence says nothing about the power in between.
        reading(5, 10),
        reading(6, -2),
      ],
      'power'
    );
    expect(result).toEqual({
      spans: [
        { start: at(0), end: at(0.5), energy: 10 },
        { start: at(0.5), end: at(1), energy: 15 },
        { start: at(1), end: at(2), energy: 20 },
        { start: at(5), end: at(6), energy: 4 },
      ],
      resets: 0,
      gaps: 1,
    });
    // Power may fall without being a reset.
    expect(meterEnergy([reading(0, 5), reading(1, 1)], 'power').resets).toBe(0);
  });
});

describe('spreading over days', () => {
  it('splits spans across midnight in proportion to time and tracks coverage', () => {
    const { amounts, covered } = spreadOverDays(
      [
        // 18:00 to 06:00: half in the evening, half the next morning.
        { start: at(18), end: at(30), amount: 120 },
        { start: at(30), end: at(48), amount: 18 },
        // Before the first day: only its last six hours count.
        { start: at(-6), end: at(6), amount: 12 },
        // No length: nothing to spread.
        { start: at(10), end: at(10), amount: 99 },
        // Past the last day.
        { start: at(72), end: at(80), amount: 5 },
      ],
      midnight,
      3
    );
    expect(amounts).toEqual([60 + 6, 60 + 18, 0]);
    expect(covered).toEqual([12 * HOUR, DAY_MS, 0]);
  });

  it('spreads a long span over every day it touches', () => {
    const { amounts, covered } = spreadOverDays(
      [{ start: at(12), end: at(12 + 72), amount: 72 }],
      midnight,
      5
    );
    expect(amounts).toEqual([12, 24, 24, 12, 0]);
    expect(covered).toEqual([12 * HOUR, DAY_MS, DAY_MS, 12 * HOUR, 0]);
  });
});

describe('ISO weeks', () => {
  it('start on the Monday of the week', () => {
    expect(weekStart('2026-09-07')).toBe('2026-09-07');
    expect(weekStart('2026-09-13')).toBe('2026-09-07');
    expect(weekStart('2026-11-01')).toBe('2026-10-26');
    // Across a year end: Friday 1 January 2027 belongs to the week of 28 December.
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
  });
});

const date = (offset: number) =>
  new Date(midnight + offset * DAY_MS).toISOString().slice(0, 10);
/**
 * Ten baseline days whose energy is 50 + 2·units plus ±3 kWh of noise that is
 * uncorrelated with production, so least squares returns b₀ = 50 and b₁ = 2 exactly and
 * the residuals are the noise: s² = 90 / 8, x̄ = 250 and Sxx = 100,000.
 */
const units = [100, 100, 200, 200, 300, 300, 400, 400, 250, 250];
const baseline: DayInput[] = units.map((value, index) => ({
  date: date(index),
  period: 'baseline',
  energy: 50 + 2 * value + (index % 2 ? -3 : 3),
  goodUnits: value,
}));
/** Reporting days using 10% less than the model expects, one unmeasured, one beyond the range. */
const reporting: DayInput[] = [
  { date: date(10), period: 'reporting', energy: 585, goodUnits: 300 },
  { date: date(11), period: 'reporting', energy: 585, goodUnits: 300 },
  { date: date(12), period: 'reporting', energy: null, goodUnits: 300 },
  { date: date(13), period: 'reporting', energy: 945, goodUnits: 500 },
];

describe('the energy performance of a reporting period', () => {
  const analysis = analyseEnergy([...baseline, ...reporting], 0.95);

  it('fits the baseline model of energy against good units', () => {
    expect(analysis.status).toBe('fitted');
    expect(analysis.reason).toBeNull();
    const model = analysis.model!;
    expect(model.intercept.estimate).toBeCloseTo(50, 10);
    expect(model.slope.estimate).toBeCloseTo(2, 12);
    expect(model.residualStandardError).toBeCloseTo(Math.sqrt(90 / 8), 10);
    expect(model).toMatchObject({
      observations: 10,
      meanX: 250,
      sumSquaresX: 100000,
    });
    expect(analysis.baseline).toEqual({
      days: 10,
      energy: 10 * 50 + 2 * 2500,
      goodUnits: 2500,
      energyPerUnit: 5500 / 2500,
      flagged: { above: 0, below: 0 },
    });
  });

  it('compares each day with its prediction interval', () => {
    const day = analysis.days[10];
    // ŷ = 650 ± t(0.975, 8)·s·√(1 + 1/10 + 50²/100,000).
    const spread =
      studentTQuantile(0.975, 8) * Math.sqrt(90 / 8) * Math.sqrt(1.125);
    expect(day.expected).toBeCloseTo(650, 9);
    expect(day.lower).toBeCloseTo(650 - spread, 9);
    expect(day.upper).toBeCloseTo(650 + spread, 9);
    expect(day).toMatchObject({
      energyPerUnit: 1.95,
      flag: 'below',
      extrapolated: false,
    });
    expect(analysis.days[12]).toMatchObject({
      energy: null,
      energyPerUnit: null,
      expected: null,
      flag: null,
      cusum: null,
    });
    expect(analysis.days[13]).toMatchObject({
      expected: expect.closeTo(1050, 9),
      flag: 'below',
      extrapolated: true,
    });
    // The baseline's ±3 kWh lie well inside its own intervals.
    expect(analysis.days.slice(0, 10).every((value) => !value.flag)).toBe(true);
  });

  it('accumulates actual less expected energy, which ends the baseline at 0', () => {
    const cusum = analysis.days.map((day) => day.cusum);
    expect(cusum[0]).toBeCloseTo(3, 9);
    expect(cusum[1]).toBeCloseTo(0, 9);
    expect(cusum[9]).toBeCloseTo(0, 9);
    expect(cusum[10]).toBeCloseTo(-65, 9);
    expect(cusum[11]).toBeCloseTo(-130, 9);
    expect(cusum[13]).toBeCloseTo(-235, 9);
  });

  it('totals the savings with their interval', () => {
    const expected = totalPredictionInterval(
      analysis.model!,
      [300, 300, 500],
      0.95
    );
    const spread = expected.upper - expected.estimate;
    expect(analysis.reporting).toEqual({
      days: 3,
      energy: 2115,
      goodUnits: 1100,
      energyPerUnit: 2115 / 1100,
      flagged: { above: 0, below: 3 },
      expected: expect.closeTo(2350, 9),
      expectedEnergyPerUnit: expect.closeTo(2350 / 1100, 12),
      savings: expect.closeTo(235, 9),
      savingsLower: expect.closeTo(235 - spread, 9),
      savingsUpper: expect.closeTo(235 + spread, 9),
      savingsPercent: expect.closeTo(10, 9),
      extrapolated: 1,
    });
  });

  it('adds up measured days by ISO week within each period', () => {
    // Baseline: Monday 7 to Wednesday 16 September; reporting Thursday 17 to Sunday 20.
    expect(
      analysis.weeks.map(({ start, period, days }) => ({ start, period, days }))
    ).toEqual([
      { start: '2026-09-07', period: 'baseline', days: 7 },
      { start: '2026-09-14', period: 'baseline', days: 3 },
      { start: '2026-09-14', period: 'reporting', days: 3 },
    ]);
    expect(analysis.weeks[2]).toMatchObject({
      energy: 2115,
      goodUnits: 1100,
      energyPerUnit: 2115 / 1100,
      expected: expect.closeTo(2350, 9),
    });
  });
});

describe('baselines that cannot be modelled', () => {
  it('needs ten measured baseline days', () => {
    expect(MINIMUM_BASELINE_DAYS).toBe(10);
    const short = analyseEnergy(
      [...baseline.slice(0, 9), { ...baseline[9], energy: null }, ...reporting],
      0.95
    );
    expect(short).toMatchObject({
      status: 'insufficient-data',
      reason: 'too-few-days',
      model: null,
      baseline: { days: 9 },
      reporting: {
        days: 3,
        energy: 2115,
        expected: null,
        savings: null,
        extrapolated: 0,
      },
    });
    expect(short.days.every((day) => day.cusum === null)).toBe(true);
    expect(short.weeks[2]).toMatchObject({ expected: null, days: 3 });
  });

  it('needs production that varies', () => {
    const flat = analyseEnergy(
      baseline.map((day) => ({ ...day, goodUnits: 0 })),
      0.95
    );
    expect(flat).toMatchObject({
      status: 'insufficient-data',
      reason: 'no-production-variation',
      baseline: { days: 10, goodUnits: 0, energyPerUnit: null },
    });
  });

  it('leaves the reporting totals open without measured reporting days', () => {
    const idle = analyseEnergy([...baseline, { ...reporting[2] }], 0.9);
    expect(idle.status).toBe('fitted');
    expect(idle.reporting).toMatchObject({
      days: 0,
      energy: 0,
      energyPerUnit: null,
      expected: null,
      savings: null,
    });
    // An idle day uses base load only and is flagged above when it uses more.
    const model = fitLine(
      units,
      baseline.map((day) => day.energy!)
    )!;
    const spike = analyseEnergy(
      [
        ...baseline,
        { date: date(10), period: 'reporting', energy: 200, goodUnits: 0 },
      ],
      0.9
    );
    expect(spike.days[10]).toMatchObject({
      expected: expect.closeTo(model.intercept.estimate, 9),
      energyPerUnit: null,
      flag: 'above',
      extrapolated: true,
    });
    expect(spike.reporting).toMatchObject({
      expectedEnergyPerUnit: null,
      flagged: { above: 1, below: 0 },
    });
    // A line that crosses below zero expects less than nothing of an idle day: no percentage.
    const proportional = analyseEnergy(
      [
        ...baseline.map((day) => ({ ...day, energy: day.energy! - 60 })),
        { date: date(10), period: 'reporting', energy: 0, goodUnits: 0 },
      ],
      0.9
    );
    expect(proportional.reporting).toMatchObject({
      expected: expect.closeTo(-10, 9),
      savings: expect.closeTo(-10, 9),
      savingsPercent: null,
    });
  });
});
