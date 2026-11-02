import { describe, expect, it } from 'vitest';
import {
  fitLine,
  fittedValue,
  MINIMUM_OBSERVATIONS,
  predictionInterval,
  regularizedBeta,
  studentTCdf,
  studentTQuantile,
  totalPredictionInterval,
} from './regression';

// Anscombe (1973), "Graphs in statistical analysis": four data sets with the same
// regression. R's lm() reports for the first: intercept 3.0001 (standard error 1.1247,
// t 2.667, p 0.02573), slope 0.5001 (0.1179, t 4.241, p 0.00217), residual standard
// error 1.237 on 9 degrees of freedom and R² 0.6665.
const x = [10, 8, 13, 9, 11, 14, 6, 4, 12, 7, 5];
const anscombe = [
  [x, [8.04, 6.95, 7.58, 8.81, 8.33, 9.96, 7.24, 4.26, 10.84, 4.82, 5.68]],
  [x, [9.14, 8.14, 8.74, 8.77, 9.26, 8.1, 6.13, 3.1, 9.13, 7.26, 4.74]],
  [x, [7.46, 6.77, 12.74, 7.11, 7.81, 8.84, 6.08, 5.39, 8.15, 6.42, 5.73]],
  [
    [8, 8, 8, 8, 8, 8, 8, 19, 8, 8, 8],
    [6.58, 5.76, 7.71, 8.84, 8.47, 7.04, 5.25, 12.5, 5.56, 7.91, 6.89],
  ],
] as const;

describe("Student's t distribution", () => {
  it('matches tabulated quantiles', () => {
    const table: [number, number, number][] = [
      [0.975, 1, 12.7062047362],
      [0.975, 2, 4.3026527297],
      [0.975, 9, 2.2621571628],
      [0.975, 30, 2.0422724563],
      [0.95, 10, 1.8124611228],
      [0.995, 5, 4.0321429836],
      [0.9995, 3, 12.9239786367],
      [0.999, 1, 318.3088389856],
    ];
    for (const [probability, freedom, t] of table) {
      expect(studentTQuantile(probability, freedom)).toBeCloseTo(t, 8);
      expect(studentTQuantile(1 - probability, freedom)).toBeCloseTo(-t, 8);
    }
    // With many degrees of freedom t approaches the standard normal.
    expect(studentTQuantile(0.975, 1e6)).toBeCloseTo(1.959966, 5);
    expect(studentTQuantile(0.5, 4)).toBe(0);
    expect(() => studentTQuantile(1, 4)).toThrow(RangeError);
    expect(() => studentTQuantile(0.9, 0)).toThrow(RangeError);
  });

  it('inverts its distribution function', () => {
    // One degree of freedom is the Cauchy distribution: P(T ≤ -1) = 1/4.
    expect(studentTCdf(-1, 1)).toBeCloseTo(0.25, 14);
    expect(studentTCdf(0, 7)).toBe(0.5);
    for (const freedom of [1, 3, 9, 120])
      for (const probability of [0.9, 0.975, 0.999])
        expect(
          studentTCdf(studentTQuantile(probability, freedom), freedom)
        ).toBeCloseTo(probability, 12);
    expect(() => studentTCdf(1, -2)).toThrow(RangeError);
  });

  it('rests on the regularized incomplete beta function', () => {
    // I_x(1, 1) = x, I_x(a, 1) = x^a and I_½(a, a) = ½ by symmetry.
    expect(regularizedBeta(0.3, 1, 1)).toBeCloseTo(0.3, 14);
    expect(regularizedBeta(0.2, 3, 1)).toBeCloseTo(0.008, 14);
    expect(regularizedBeta(0.5, 2.5, 2.5)).toBeCloseTo(0.5, 14);
    expect(regularizedBeta(0.9, 2, 5) + regularizedBeta(0.1, 5, 2)).toBeCloseTo(
      1,
      14
    );
    expect(regularizedBeta(0, 2, 3)).toBe(0);
    expect(regularizedBeta(1, 2, 3)).toBe(1);
    expect(() => regularizedBeta(0.5, 0, 1)).toThrow(RangeError);
  });
});

describe('least-squares lines', () => {
  it("reproduces R's regression of Anscombe's first data set", () => {
    const model = fitLine(...anscombe[0])!;
    expect(model).toMatchObject({
      observations: 11,
      degreesOfFreedom: 9,
      meanX: 9,
      sumSquaresX: 110,
      minimumX: 4,
      maximumX: 14,
    });
    expect(model.intercept.estimate).toBeCloseTo(3.0001, 4);
    expect(model.intercept.standardError).toBeCloseTo(1.1247, 4);
    expect(model.intercept.tStatistic).toBeCloseTo(2.667, 3);
    expect(model.intercept.pValue).toBeCloseTo(0.02573, 5);
    expect(model.slope.estimate).toBeCloseTo(0.5001, 4);
    expect(model.slope.standardError).toBeCloseTo(0.1179, 4);
    expect(model.slope.tStatistic).toBeCloseTo(4.241, 3);
    expect(model.slope.pValue).toBeCloseTo(0.00217, 5);
    expect(model.residualStandardError).toBeCloseTo(1.237, 3);
    expect(model.rSquared).toBeCloseTo(0.6665, 4);
  });

  it('gives all four of Anscombe’s data sets the same line', () => {
    for (const [xs, ys] of anscombe) {
      const model = fitLine(xs, ys)!;
      expect(model.intercept.estimate).toBeCloseTo(3, 2);
      expect(model.slope.estimate).toBeCloseTo(0.5, 3);
      expect(model.rSquared).toBeCloseTo(0.667, 2);
      expect(model.residualStandardError).toBeCloseTo(1.237, 2);
    }
  });

  it('declines lines it cannot determine and treats a perfect fit honestly', () => {
    expect(MINIMUM_OBSERVATIONS).toBe(3);
    expect(fitLine([1, 2], [3, 5])).toBeNull();
    expect(fitLine([4, 4, 4, 4], [1, 2, 3, 4])).toBeNull();
    // Equal values whose mean rounds still have no spread.
    expect(fitLine([0.1, 0.1, 0.1], [1, 2, 3])).toBeNull();
    expect(() => fitLine([1, 2, 3], [1, 2])).toThrow(RangeError);
    const exact = fitLine([0, 1, 2, 3], [5, 7, 9, 11])!;
    expect(exact.intercept).toEqual({
      estimate: 5,
      standardError: 0,
      tStatistic: null,
      pValue: null,
    });
    expect(exact.slope.estimate).toBe(2);
    expect(exact.rSquared).toBe(1);
    expect(predictionInterval(exact, 10, 0.95)).toEqual({
      estimate: 25,
      lower: 25,
      upper: 25,
    });
    // A constant y is explained exactly by the flat line.
    expect(fitLine([1, 2, 3], [4, 4, 4])).toMatchObject({
      slope: { estimate: 0 },
      rSquared: 1,
    });
  });

  it('keeps large, close values accurate', () => {
    // A meter near 1e9 kWh moving by a few kWh a day: textbook sums of squares would
    // lose every significant digit here. Sxy = 33.5 and Sxx = 17.5 about the means.
    const days = [1, 2, 3, 4, 5, 6];
    const energy = days.map((day) => 1e9 + 2 * day + (day % 2 ? 0.5 : -0.5));
    const model = fitLine(days, energy)!;
    expect(model.slope.estimate).toBeCloseTo(33.5 / 17.5, 8);
    expect(model.intercept.estimate - 1e9).toBeCloseTo(0.3, 6);
  });
});

describe('prediction intervals', () => {
  const model = fitLine(...anscombe[0])!;

  it('widens away from the mean of x', () => {
    // At x = 10: ŷ = 8.001 and s·√(1 + 1/11 + 1/110) = 1.29697, times t(0.975, 9).
    const atTen = predictionInterval(model, 10, 0.95);
    expect(atTen.estimate).toBeCloseTo(8.001, 3);
    expect(atTen.lower).toBeCloseTo(5.0671, 4);
    expect(atTen.upper).toBeCloseTo(10.9349, 4);
    expect(fittedValue(model, 10)).toBe(atTen.estimate);
    const half = (value: { lower: number; upper: number }) =>
      (value.upper - value.lower) / 2;
    expect(half(predictionInterval(model, 0, 0.95))).toBeGreaterThan(
      half(predictionInterval(model, 9, 0.95))
    );
    expect(half(predictionInterval(model, 9, 0.99))).toBeGreaterThan(
      half(predictionInterval(model, 9, 0.95))
    );
    expect(() => predictionInterval(model, 9, 1)).toThrow(RangeError);
  });

  it('bounds the total of several new observations', () => {
    // One observation is the ordinary prediction interval.
    expect(totalPredictionInterval(model, [10], 0.95)).toEqual(
      predictionInterval(model, 10, 0.95)
    );
    // Four days at x̄: 4ȳ ± t·s·√(4 + 16/11).
    const four = totalPredictionInterval(model, [9, 9, 9, 9], 0.9);
    const mean = fittedValue(model, 9);
    expect(four.estimate).toBeCloseTo(4 * mean, 10);
    expect(four.upper - four.estimate).toBeCloseTo(
      studentTQuantile(0.95, 9) *
        model.residualStandardError *
        Math.sqrt(4 + 16 / 11),
      10
    );
    // Offsets either side of x̄ cancel in the total, so only their count widens it.
    const balanced = totalPredictionInterval(model, [4, 14], 0.9);
    const centred = totalPredictionInterval(model, [9, 9], 0.9);
    expect(balanced.upper - balanced.estimate).toBeCloseTo(
      centred.upper - centred.estimate,
      10
    );
    expect(totalPredictionInterval(model, [], 0.9)).toEqual({
      estimate: 0,
      lower: 0,
      upper: 0,
    });
  });
});
