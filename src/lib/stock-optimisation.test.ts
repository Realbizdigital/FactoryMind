import { describe, expect, it } from 'vitest';
import {
  abcClasses,
  cycleServiceLevel,
  DEMAND_PERIODS,
  economicOrderQuantity,
  leadTimeDemand,
  normalCdf,
  normalQuantile,
  overdispersed,
  poissonCdf,
  poissonQuantile,
  SETTING_LIMIT,
  stockPolicy,
  summariseDemand,
  xyzClass,
  type DemandSummary,
  type PolicyInput,
} from './stock-optimisation';

const month = DEMAND_PERIODS.month.days;
const summary = (mean: number, standardDeviation: number): DemandSummary => ({
  periods: 30,
  total: 30 * mean,
  mean,
  standardDeviation,
  coefficientOfVariation: standardDeviation / mean,
});
const policy = (input: Partial<PolicyInput> & { demand: number[] }) =>
  stockPolicy({
    periodDays: month,
    leadTimeDays: month,
    serviceLevel: 0.95,
    wholeUnits: true,
    orderingCost: 50,
    holdingCost: 10,
    ...input,
  });

describe('the normal distribution', () => {
  it('matches tabulated quantiles across the service levels offered', () => {
    const table: [number, number][] = [
      [0.8, 0.8416212336],
      [0.9, 1.2815515655],
      [0.95, 1.644853627],
      [0.975, 1.9599639845],
      [0.99, 2.326347874],
      [0.995, 2.5758293035],
      [0.999, 3.0902323062],
    ];
    for (const [probability, z] of table) {
      expect(normalQuantile(probability)).toBeCloseTo(z, 8);
      expect(normalQuantile(1 - probability)).toBeCloseTo(-z, 8);
    }
    expect(normalQuantile(0.5)).toBe(0);
    expect(() => normalQuantile(1)).toThrow(RangeError);
    expect(() => normalQuantile(0)).toThrow(RangeError);
  });

  it('matches tabulated values of the distribution function', () => {
    const table: [number, number][] = [
      [0, 0.5],
      [1, 0.8413447461],
      [-1, 0.1586552539],
      [1.96, 0.9750021049],
      [3, 0.998650102],
    ];
    for (const [x, probability] of table)
      expect(normalCdf(x)).toBeCloseTo(probability, 9);
    for (const probability of [0.8, 0.95, 0.999])
      expect(normalCdf(normalQuantile(probability))).toBeCloseTo(
        probability,
        10
      );
  });
});

describe('the Poisson distribution', () => {
  it('matches the cumulative Poisson table', () => {
    // Standard tables of P(N <= k): mean 2 and mean 0.5.
    const two = [0.135335, 0.406006, 0.676676, 0.857123, 0.947347, 0.983436];
    two.forEach((probability, k) =>
      expect(poissonCdf(k, 2)).toBeCloseTo(probability, 6)
    );
    expect(poissonCdf(2, 0.5)).toBeCloseTo(0.985612, 6);
    expect(poissonCdf(-1, 2)).toBe(0);
    expect(poissonCdf(0, 0)).toBe(1);
    // The sum stops once the tail is negligible, however large the count.
    expect(poissonCdf(1e9, 3)).toBe(1);
    expect(() => poissonCdf(1, 701)).toThrow(RangeError);
  });

  it('finds the smallest count that reaches a probability', () => {
    expect(poissonQuantile(0.95, 2)).toBe(5);
    expect(poissonQuantile(0.9, 2)).toBe(4);
    expect(poissonQuantile(0.5, 0.5)).toBe(0);
    // Exactly reached counts as reached.
    expect(poissonQuantile(poissonCdf(3, 2), 2)).toBe(3);
    expect(poissonQuantile(0.999, 600)).toBeGreaterThan(600);
    expect(() => poissonQuantile(1, 2)).toThrow(RangeError);
    expect(() => poissonQuantile(0.9, -1)).toThrow(RangeError);
  });
});

describe('demand statistics', () => {
  it('summarises demand per period with the sample standard deviation', () => {
    const result = summariseDemand([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(result).toMatchObject({ periods: 8, total: 40, mean: 5 });
    expect(result.standardDeviation).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(result.coefficientOfVariation).toBeCloseTo(Math.sqrt(32 / 7) / 5);
    expect(summariseDemand([3])).toMatchObject({ standardDeviation: 0 });
    expect(summariseDemand([0, 0])).toMatchObject({
      mean: 0,
      coefficientOfVariation: null,
    });
    expect(summariseDemand([])).toMatchObject({ periods: 0, mean: 0 });
  });

  it('rejects the Poisson model for demand drawn several units at a time', () => {
    // Twelve units once a year: index 11 * 12 / 1 = 132, far above χ²(0.95, 11) = 19.68.
    expect(
      overdispersed(summariseDemand([0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0]))
    ).toBe(true);
    expect(
      overdispersed(summariseDemand([1, 0, 2, 1, 0, 1, 1, 0, 2, 1, 0, 1]))
    ).toBe(false);
    // On either side of the critical value: index (n - 1)s²/x̄ against 19.675.
    const twelve = (variance: number) => ({
      ...summary(1, Math.sqrt(variance)),
      periods: 12,
    });
    expect(overdispersed(twelve(19.6 / 11))).toBe(false);
    expect(overdispersed(twelve(19.7 / 11))).toBe(true);
    expect(overdispersed(summariseDemand([4]))).toBe(false);
    expect(overdispersed(summariseDemand([0, 0, 0]))).toBe(false);
  });
});

describe('ABC and XYZ classes', () => {
  it('closes A at 80% and B at 95% of the usage value, in the order given', () => {
    // Ranked: 500 (0% above), 300 (50%), 100 (80%), 60 (90%), 30 (96%), 10 (99%).
    expect(abcClasses([100, 500, 10, 300, 60, 30])).toEqual([
      'B',
      'A',
      'C',
      'A',
      'B',
      'C',
    ]);
  });

  it('keeps the most valuable part in A however dominant it is', () => {
    expect(abcClasses([90, 6, 4])).toEqual(['A', 'B', 'C']);
  });

  it('closes a class at its limit despite rounding in the sums', () => {
    // 2.68 + 1.28 is exactly 80% of 4.95, but sums to a hair under 0.8 · 4.95.
    expect(abcClasses([2.68, 1.28, 0.99])).toEqual(['A', 'A', 'B']);
  });

  it('puts unused parts in C and breaks ties by the order given', () => {
    expect(abcClasses([0, 0])).toEqual(['C', 'C']);
    expect(abcClasses([])).toEqual([]);
    expect(abcClasses([50, 50, 0])).toEqual(['A', 'A', 'C']);
    expect(abcClasses([40, 40, 20])).toEqual(['A', 'A', 'B']);
  });

  it('classes demand variability at coefficients of variation of 0.5 and 1', () => {
    expect([0, 0.5, 0.51, 1, 1.01, 3.46].map(xyzClass)).toEqual([
      'X',
      'X',
      'Y',
      'Y',
      'Z',
      'Z',
    ]);
  });
});

describe('order quantity and reorder point', () => {
  it('reproduces the textbook economic order quantity', () => {
    // Heizer and Render, Operations Management: annual demand 1,000 units, $10 per
    // order and $0.50 per unit-year give 200 units, five orders a year.
    expect(economicOrderQuantity(1000, 10, 0.5)).toBeCloseTo(200, 10);
  });

  it('reproduces textbook reorder points with safety stock', () => {
    // Heizer and Render: daily demand 15 with σ 5 over a constant 2-day lead time, 90%
    // service: 30 + 1.28 · 5√2 = 39.02 (39.06 with the exact z).
    const daily = leadTimeDemand(summary(15, 5), 1, 2, false);
    expect(daily).toMatchObject({ model: 'normal', mean: 30 });
    expect(daily.standardDeviation).toBeCloseTo(5 * Math.SQRT2, 12);
    expect(
      daily.mean + normalQuantile(0.9) * daily.standardDeviation
    ).toBeCloseTo(39.06, 2);
    // Lead-time demand 350 with σ 10 at 95%: safety stock 16.45, reorder point 366.45.
    const kits = leadTimeDemand(summary(350, 10), 1, 1, false);
    expect(
      kits.mean + normalQuantile(0.95) * kits.standardDeviation
    ).toBeCloseTo(366.45, 2);
  });

  it('models slow movers counted in whole units as Poisson', () => {
    const slow = [1, 0, 2, 1, 0, 1, 1, 0, 2, 1, 0, 1];
    const result = policy({ demand: slow, holdingCost: 10 });
    expect(result.leadTime.model).toBe('poisson');
    expect(result.leadTime.mean).toBeCloseTo(10 / 12, 12);
    // P(N <= 2) = 0.9476 and P(N <= 3) = 0.9895 for a mean of 5/6.
    expect(result.reorderPoint).toBe(3);
    expect(result.safetyStock).toBeCloseTo(3 - 10 / 12, 12);
    expect(result.serviceLevel).toBeCloseTo(0.989583, 6);
    // Ten a year at $50 an order and $10 a unit-year: √(2 · 10 · 50 / 10) = 10.
    expect(result.annualDemand).toBeCloseTo(10, 12);
    expect(result.orderQuantity).toBe(10);
    // The same demand in litres is not a count, so it stays normal.
    expect(policy({ demand: slow, wholeUnits: false }).leadTime.model).toBe(
      'normal'
    );
  });

  it('keeps lumpy slow movers on the normal model with their variability', () => {
    const result = policy({ demand: [0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0] });
    expect(result.leadTime.model).toBe('normal');
    // 1 + 1.645 · √12 = 6.70, rounded up to whole units.
    expect(result.leadTime.standardDeviation).toBeCloseTo(Math.sqrt(12), 12);
    expect(result.reorderPoint).toBe(7);
    expect(result.serviceLevel).toBeGreaterThanOrEqual(0.95);
  });

  it('scales weekly demand to the lead time for fast movers', () => {
    const weekly = [38, 42, 40, 35, 45, 40, 39, 41, 44, 36];
    const result = policy({
      demand: weekly,
      periodDays: 7,
      leadTimeDays: 14,
      serviceLevel: 0.99,
    });
    const sd = summariseDemand(weekly).standardDeviation;
    expect(result.leadTime).toMatchObject({ model: 'normal', mean: 80 });
    expect(result.leadTime.standardDeviation).toBeCloseTo(sd * Math.SQRT2, 12);
    expect(result.reorderPoint).toBe(
      Math.ceil(80 + normalQuantile(0.99) * sd * Math.SQRT2)
    );
    expect(result.annualDemand).toBeCloseTo((40 * 365.25) / 7, 9);
  });

  it('keeps thousandths for parts measured in decimal units', () => {
    const result = policy({
      demand: [12.5, 10.25, 14, 11.75, 13.1, 12.4],
      wholeUnits: false,
      holdingCost: 0.9,
    });
    const exact =
      result.leadTime.mean +
      normalQuantile(0.95) * result.leadTime.standardDeviation;
    expect(result.reorderPoint).toBe(Math.ceil(exact * 1000) / 1000);
    expect(result.reorderPoint - exact).toBeLessThan(0.001);
    const thousandths = (value: number) =>
      value * 1000 - Math.round(value * 1000);
    expect(thousandths(result.reorderPoint)).toBeCloseTo(0, 9);
    expect(thousandths(result.orderQuantity!)).toBeCloseTo(0, 9);
    expect(result.orderQuantity).not.toBe(Math.round(result.orderQuantity!));
  });

  it('never switches reordering off for a part with demand', () => {
    // Lead-time demand 0.03: no demand in the lead time has probability 0.97.
    const rare = policy({
      demand: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      leadTimeDays: 10,
      serviceLevel: 0.9,
    });
    expect(rare.leadTime.model).toBe('poisson');
    expect(rare.reorderPoint).toBe(1);
    const trickle = policy({
      demand: [0.001, 0, 0, 0, 0, 0],
      wholeUnits: false,
      holdingCost: 1e6,
    });
    expect(trickle.reorderPoint).toBeGreaterThan(0);
    expect(trickle.orderQuantity).toBe(0.001);
  });

  it('leaves the order quantity open without a holding cost and caps settings', () => {
    expect(
      policy({ demand: [20, 20, 20, 20, 20, 20], holdingCost: 0 })
    ).toMatchObject({ orderQuantity: null, reorderPoint: 20, serviceLevel: 1 });
    const huge = policy({
      demand: [9e8, 1e9, 8e8, 1e9, 9e8, 1e9],
      holdingCost: 1e-6,
    });
    expect(huge.reorderPoint).toBe(SETTING_LIMIT);
    expect(huge.orderQuantity).toBe(SETTING_LIMIT);
    expect(() => policy({ demand: [0, 0, 0] })).toThrow(RangeError);
  });

  it('gives the service level of any reorder point under the model', () => {
    const poisson = {
      model: 'poisson' as const,
      mean: 2,
      standardDeviation: 0,
    };
    // A point of 4.5 in whole units reorders at 4.
    expect(cycleServiceLevel(poisson, 4.5, true)).toBeCloseTo(0.947347, 6);
    const normal = { model: 'normal' as const, mean: 10, standardDeviation: 2 };
    expect(cycleServiceLevel(normal, 12, false)).toBeCloseTo(0.8413447461, 9);
    expect(cycleServiceLevel(normal, 12.9, true)).toBeCloseTo(0.8413447461, 9);
    const steady = { model: 'normal' as const, mean: 10, standardDeviation: 0 };
    expect(cycleServiceLevel(steady, 10, true)).toBe(1);
    expect(cycleServiceLevel(steady, 9.5, false)).toBe(0);
  });
});
