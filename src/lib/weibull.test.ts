import { describe, expect, it } from 'vitest';
import {
  adjustedRanks,
  analyzeLife,
  costRate,
  failurePattern,
  fitLikelihood,
  fitRegression,
  LIKELIHOOD_MINIMUM_FAILURES,
  logGamma,
  meanLife,
  OBSERVATION_LIMIT,
  optimalReplacement,
  percentileLife,
  PLAUSIBLE_SHAPE,
  reliability,
  survivalIntegral,
  type LifeObservation,
} from './weibull';

const failed = (...times: number[]): LifeObservation[] =>
  times.map((time) => ({ time, failed: true }));
const suspended = (...times: number[]): LifeObservation[] =>
  times.map((time) => ({ time, failed: false }));
/** Within `percent` of the expected value. */
const near = (actual: number, expected: number, percent: number) =>
  expect(Math.abs(actual - expected) / Math.abs(expected)).toBeLessThan(
    percent / 100
  );

/** mulberry32: repeatable uniform numbers in (0, 1) for simulated samples. */
function uniform(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return (((value ^ (value >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
}
/** Weibull lives by inversion, t = η(-ln U)^(1/β), optionally censored at random ages. */
function simulate(
  beta: number,
  eta: number,
  count: number,
  seed: number,
  censorBefore?: number
): LifeObservation[] {
  const next = uniform(seed);
  return Array.from({ length: count }, () => {
    const life = eta * (-Math.log(next())) ** (1 / beta);
    const censor =
      censorBefore === undefined ? Infinity : next() * censorBefore;
    return life <= censor
      ? { time: life, failed: true }
      : { time: censor, failed: false };
  });
}

// ReliaSoft, Life Data Analysis Reference (reliawiki.com, Weibull Parameter Estimation):
// six units failing at 16, 34, 53, 75, 93 and 120 hours. Published with exact median
// ranks: RRX beta 1.4428, eta 76.0811; MLE beta 1.933, eta 73.526.
const sixFailures = failed(16, 34, 53, 75, 93, 120);
// ReliaSoft, Weibull Distribution Examples (suspension data): 8 failures and 11
// suspensions in days. Published: RRX beta 0.914, eta 79.38; MLE beta 1.145, eta 65.97.
const widgets = [
  ...failed(2, 5, 11, 23, 29, 37, 43, 59),
  ...suspended(3, 7, 13, 17, 19, 31, 41, 47, 53, 61, 67),
];

describe('special functions and derived values', () => {
  it('computes ln Γ to near double precision, reflecting small arguments', () => {
    expect(logGamma(1)).toBeCloseTo(0, 14);
    expect(logGamma(2)).toBeCloseTo(0, 14);
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 13);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 13);
    expect(logGamma(1.5)).toBeCloseTo(-0.12078223763524522, 13);
    expect(logGamma(1e-3)).toBeCloseTo(6.907178885383853, 12);
    expect(logGamma(100)).toBeCloseTo(359.1342053695754, 10);
    for (const bad of [0, -1, NaN, Infinity])
      expect(() => logGamma(bad)).toThrow(RangeError);
  });

  it('derives mean life, B lives, survival and the failure pattern', () => {
    expect(meanLife(1, 500)).toBeCloseTo(500, 9);
    expect(meanLife(2, 1000)).toBeCloseTo((1000 * Math.sqrt(Math.PI)) / 2, 9);
    expect(percentileLife(1, 1000, 0.1)).toBeCloseTo(-1000 * Math.log(0.9), 9);
    expect(percentileLife(3, 200, 1 - Math.exp(-1))).toBeCloseTo(200, 9);
    expect(reliability(2.5, 100, 100)).toBeCloseTo(Math.exp(-1), 12);
    expect(reliability(2.5, 100, 0)).toBe(1);
    expect(failurePattern(0.94)).toBe('infant-mortality');
    expect(failurePattern(0.95)).toBe('random');
    expect(failurePattern(1.05)).toBe('random');
    expect(failurePattern(1.06)).toBe('wear-out');
  });
});

describe('median-rank regression', () => {
  it('reproduces the six-failure textbook example with Bernard ranks', () => {
    const fit = fitRegression(sixFailures)!;
    expect(fit.points.map((point) => point.unreliability)).toEqual(
      [1, 2, 3, 4, 5, 6].map((rank) => (rank - 0.3) / 6.4)
    );
    expect(fit.beta).toBeCloseTo(1.43966, 4);
    expect(fit.eta).toBeCloseTo(76.1096, 3);
    expect(fit.rSquared).toBeCloseTo(0.99118, 4);
    // Bernard's approximation stays within 0.3% of the exact median ranks.
    near(fit.beta, 1.4428, 0.3);
    near(fit.eta, 76.0811, 0.1);
  });

  it("adjusts ranks for suspensions by Johnson's method", () => {
    const points = adjustedRanks([
      ...failed(5100, 9500, 22000, 40000),
      ...suspended(15000),
    ]);
    expect(points.map((point) => point.time)).toEqual([
      5100, 9500, 22000, 40000,
    ]);
    expect(points.map((point) => point.rank)).toEqual([
      1,
      2,
      expect.closeTo(10 / 3, 12),
      expect.closeTo(14 / 3, 12),
    ]);
    expect(points[2].unreliability).toBeCloseTo((10 / 3 - 0.3) / 5.4, 12);
    // A suspension at the same age as a failure is ranked after it.
    expect(
      adjustedRanks([...suspended(10), ...failed(10, 20)]).map(
        (point) => point.rank
      )
    ).toEqual([1, 2.5]);
  });

  it('matches the published suspension example', () => {
    const fit = fitRegression(widgets)!;
    expect(fit.points).toHaveLength(8);
    near(fit.beta, 0.914, 0.5);
    near(fit.eta, 79.38, 0.2);
    expect(fit.rSquared).toBeCloseTo(0.9792, 3);
  });

  it('refuses data without a spread of failure times', () => {
    expect(fitRegression(failed(40, 40, 40))).toBeNull();
    expect(fitRegression([...failed(40), ...suspended(10, 90)])).toBeNull();
    // Lives beyond the largest double cannot give a finite scale.
    expect(
      fitRegression([
        ...failed(1e306, 1e307, 1e308),
        ...suspended(...Array<number>(30).fill(1.7e308)),
      ])
    ).toBeNull();
  });
});

describe('maximum likelihood', () => {
  it('reproduces the published complete and censored examples', () => {
    const six = fitLikelihood(sixFailures)!;
    expect(six.beta).toBeCloseTo(1.933, 3);
    expect(six.eta).toBeCloseTo(73.526, 3);
    expect(six.logLikelihood).toBeCloseTo(-29.5849, 4);
    const censored = fitLikelihood(widgets)!;
    expect(censored.beta).toBeCloseTo(1.145, 3);
    expect(censored.eta).toBeCloseTo(65.97, 2);
    expect(censored.logLikelihood).toBeCloseTo(-42.0054, 4);
  });

  it('recovers known parameters from seeded simulated samples', () => {
    const complete = simulate(2.2, 1500, 500, 20261101);
    const likelihood = fitLikelihood(complete)!;
    near(likelihood.beta, 2.2, 6);
    near(likelihood.eta, 1500, 3);
    const regression = fitRegression(complete)!;
    near(regression.beta, 2.2, 10);
    near(regression.eta, 1500, 4);
    // About a third of the lives are suspended before they fail.
    const censored = simulate(0.7, 300, 600, 7, 900);
    const suspensions = censored.filter((life) => !life.failed).length;
    expect(suspensions).toBeGreaterThan(100);
    const fit = fitLikelihood(censored)!;
    near(fit.beta, 0.7, 8);
    near(fit.eta, 300, 10);
  });

  it('returns no fit when the shape would leave the physical range', () => {
    expect(fitLikelihood(suspended(10, 20))).toBeNull();
    expect(fitLikelihood(failed(5, 5, 5))).toBeNull();
    expect(fitLikelihood(failed(1e-200, 1, 1e200))).toBeNull();
    const steep = fitLikelihood(failed(950, 980, 1000, 1020, 1050))!;
    expect(steep.beta).toBeGreaterThan(20);
    near(steep.eta, 1015, 1);
  });
});

describe('life analysis', () => {
  it('needs three failures with a measurable, distinct life', () => {
    expect(analyzeLife([...failed(10, 20), ...suspended(30)])).toEqual({
      failures: 2,
      suspensions: 1,
      excluded: 0,
      status: 'insufficient-data',
      reason: 'too-few-failures',
    });
    expect(
      analyzeLife([...failed(0, -4, NaN, Infinity, 12, 30), ...suspended(0)])
    ).toEqual({
      failures: 2,
      suspensions: 0,
      excluded: 5,
      status: 'insufficient-data',
      reason: 'too-few-failures',
    });
    expect(analyzeLife([...failed(8, 8, 8), ...suspended(20)])).toMatchObject({
      failures: 3,
      suspensions: 1,
      status: 'insufficient-data',
      reason: 'no-spread',
    });
    expect(() =>
      analyzeLife(failed(...Array<number>(OBSERVATION_LIMIT + 1).fill(1)))
    ).toThrow(RangeError);
  });

  it('heads with regression below ten failures and likelihood from ten', () => {
    const small = analyzeLife(sixFailures);
    if (small.status !== 'fitted') throw new Error('expected a fit');
    expect(small.method).toBe('median-rank-regression');
    expect(small.beta).toBe(small.regression.beta);
    expect(small.likelihood?.beta).toBeCloseTo(1.933, 3);
    expect(small.mttf).toBeCloseTo(meanLife(small.beta, small.eta), 9);
    expect(small.b10).toBeCloseTo(
      percentileLife(small.beta, small.eta, 0.1),
      9
    );
    expect(small.pattern).toBe('wear-out');
    const large = analyzeLife(
      simulate(0.6, 50, LIKELIHOOD_MINIMUM_FAILURES + 30, 99)
    );
    if (large.status !== 'fitted') throw new Error('expected a fit');
    expect(large.method).toBe('maximum-likelihood');
    expect(large.beta).toBe(large.likelihood!.beta);
    expect(large.pattern).toBe('infant-mortality');
  });

  it('keeps every derived value finite for lives near the top of the number range', () => {
    const analysis = analyzeLife([
      ...failed(1e200, 3e200, 7e200, 1.5e201),
      ...suspended(2e201),
    ]);
    if (analysis.status !== 'fitted') throw new Error('expected a fit');
    for (const value of [
      analysis.beta,
      analysis.eta,
      analysis.mttf,
      analysis.b10,
      analysis.regression.rSquared,
    ])
      expect(Number.isFinite(value)).toBe(true);
    expect(analysis.pattern).toBe('infant-mortality');
  });

  it('reports no fit when the shape would leave 0.1-20, whichever estimator heads', () => {
    expect(PLAUSIBLE_SHAPE).toEqual({ minimum: 0.1, maximum: 20 });
    const seconds = (count: number) =>
      failed(
        ...Array.from({ length: count }, (_, index) => 1000 + index / 720)
      );
    // One event logged as failures 5 s apart: regression put β near 635,000 with 3 of
    // them, and with 12 the likelihood fit had no root and regression stood in for it.
    for (const count of [3, 12])
      expect(analyzeLife(seconds(count))).toMatchObject({
        status: 'insufficient-data',
        reason: 'no-spread',
      });
    expect(fitLikelihood(seconds(12))).toBeNull();
    expect(analyzeLife(failed(950, 980, 1000, 1020, 1050, 1060))).toMatchObject(
      { reason: 'no-spread' }
    );
    expect(
      analyzeLife([...failed(1e150, 1e180, 5e190, 1e200), ...suspended(3e170)])
    ).toMatchObject({
      status: 'insufficient-data',
      reason: 'implausible-shape',
    });
    // Just inside either end, a fit is still reported.
    const quantiles = (beta: number, count: number) =>
      failed(
        ...Array.from(
          { length: count },
          (_, index) =>
            1000 * (-Math.log(1 - (index + 0.7) / (count + 0.4))) ** (1 / beta)
        )
      );
    expect(analyzeLife(quantiles(15, 10))).toMatchObject({
      status: 'fitted',
      method: 'maximum-likelihood',
      pattern: 'wear-out',
    });
    expect(analyzeLife(quantiles(0.12, 5))).toMatchObject({
      status: 'fitted',
      method: 'median-rank-regression',
      pattern: 'infant-mortality',
    });
  });

  it('heads with regression when the likelihood fit has no root', () => {
    // Suspensions beyond any real horizon push the likelihood shape below 0.01, while
    // the failures alone place a plausible regression line.
    const analysis = analyzeLife([
      ...failed(1, 2, 3, 4, 5, 6, 7, 8, 9, 10),
      ...Array.from({ length: 200 }, () => suspended(1e60)[0]),
    ]);
    expect(analysis).toMatchObject({
      failures: 10,
      status: 'fitted',
      likelihood: null,
      method: 'median-rank-regression',
    });
  });
});

describe('age replacement', () => {
  it('integrates survival exactly enough for closed forms', () => {
    expect(survivalIntegral(1, 200, 300)).toBeCloseTo(
      200 * (1 - Math.exp(-1.5)),
      6
    );
    // η·(√π/2)·erf(0.8) for β = 2, η = 1000, T = 800.
    expect(survivalIntegral(2, 1000, 800)).toBeCloseTo(657.6698563283957, 6);
    expect(survivalIntegral(2, 1000, 800, 7)).toBeCloseTo(
      survivalIntegral(2, 1000, 800, 8),
      12
    );
    expect(costRate(2, 1000, { preventive: 100, corrective: 1000 }, 800)).toBe(
      (100 * reliability(2, 1000, 800) +
        1000 * (1 - reliability(2, 1000, 800))) /
        survivalIntegral(2, 1000, 800)
    );
  });

  // References computed independently with SciPy (quad and a bounded minimiser).
  it.each([
    [2, 1000, 100, 1000, 336.45119, 0.60561214, 46.329021],
    [3, 500, 50, 1000, 148.88523, 0.50540334, 77.434258],
    [1.5, 2000, 200, 1000, 1350.984, 0.49312992, 10.965857],
  ])(
    'finds the cheapest interval for beta %s, eta %s, Cp %s, Cf %s',
    (beta, eta, preventive, corrective, interval, rate, saving) => {
      const plan = optimalReplacement(beta, eta, { preventive, corrective });
      if (!plan.recommended) throw new Error('expected an interval');
      near(plan.interval, interval, 0.001);
      near(plan.costRate, rate, 1e-5);
      near(plan.savingPercent, saving, 1e-4);
      expect(plan.runToFailureCostRate).toBeCloseTo(
        corrective / meanLife(beta, eta),
        12
      );
      expect(plan.reliabilityAtInterval).toBeCloseTo(
        reliability(beta, eta, plan.interval),
        9
      );
      // Cheaper than replacing a little earlier or later.
      for (const factor of [0.9, 1.1])
        expect(
          costRate(
            beta,
            eta,
            { preventive, corrective },
            plan.interval * factor
          )
        ).toBeGreaterThan(plan.costRate);
    }
  );

  it('scales the interval with eta and refuses intervals that cannot pay off', () => {
    const costs = { preventive: 1, corrective: 5 };
    const unit = optimalReplacement(2.5, 1, costs);
    const scaled = optimalReplacement(2.5, 4000, costs);
    if (!unit.recommended || !scaled.recommended)
      throw new Error('expected intervals');
    expect(scaled.interval / unit.interval).toBeCloseTo(4000, 6);
    expect(scaled.savingPercent).toBeCloseTo(unit.savingPercent, 9);
    expect(optimalReplacement(1, 100, costs)).toEqual({
      runToFailureCostRate: 0.05,
      recommended: false,
      reason: 'no-wear-out',
    });
    expect(optimalReplacement(0.7, 100, costs)).toMatchObject({
      reason: 'no-wear-out',
    });
    expect(
      optimalReplacement(3, 100, { preventive: 5, corrective: 5 })
    ).toMatchObject({ recommended: false, reason: 'failure-not-costlier' });
    // The optimum runs off the end of the search range.
    expect(
      optimalReplacement(1.06, 100, { preventive: 1, corrective: 1.0001 })
    ).toMatchObject({ recommended: false, reason: 'no-saving' });
    // An interior optimum that saves well under 1%.
    expect(
      optimalReplacement(2, 100, { preventive: 1, corrective: 1.5 })
    ).toMatchObject({ recommended: false, reason: 'no-saving' });
  });

  it('recommends only for the wear-out pattern and only intervals that can be kept', () => {
    // β 1.05 reads as random failure, which replacement does not help, however costly.
    for (const beta of [1.01, 1.05])
      expect(failurePattern(beta)).toBe('random');
    for (const corrective of [100, 1e9])
      expect(
        optimalReplacement(1.05, 1000, { preventive: 1, corrective })
      ).toMatchObject({ recommended: false, reason: 'no-wear-out' });
    expect(
      optimalReplacement(1.06, 1000, { preventive: 1, corrective: 100 })
    ).toMatchObject({ recommended: true });
    // An optimum at the bottom of the search range, 1e-9·η, is not an interval.
    expect(
      optimalReplacement(1.06, 100, { preventive: 1e-9, corrective: 1e9 })
    ).toMatchObject({ recommended: false, reason: 'too-short' });
    const costs = { preventive: 1, corrective: 1e4 };
    const plan = optimalReplacement(1.2, 1000, costs, 1);
    if (!plan.recommended) throw new Error('expected an interval');
    near(plan.interval, 1.775, 0.1);
    expect(optimalReplacement(1.2, 1000, costs, 2)).toMatchObject({
      recommended: false,
      reason: 'too-short',
    });
  });
});
