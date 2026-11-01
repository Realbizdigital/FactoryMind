import { describe, expect, it } from 'vitest';
import {
  analyzeGrowth,
  chiSquareQuantile,
  cramerVonMises,
  cramerVonMisesCritical,
  CHANGE_POINT_THRESHOLD,
  expectedFailures,
  failureIntensity,
  FAILURE_LIMIT,
  findChangePoint,
  fitPowerLaw,
  fleetTimeline,
  growthTrend,
  type ChangePoint,
  type PowerLawFit,
  type UptimeInterval,
} from './reliability-growth';

/** mulberry32: repeatable uniform numbers in (0, 1) for simulated histories. */
function uniform(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return (((value ^ (value >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
}
/**
 * Failure times of a power-law process up to `end`, by inverting N(t) = λt^β at the
 * arrival times of a unit-rate Poisson process.
 */
function simulate(
  beta: number,
  expected: number,
  end: number,
  next: () => number
) {
  const lambda = expected / end ** beta;
  const times: number[] = [];
  for (let arrival = -Math.log(next()); ; arrival -= Math.log(next())) {
    const time = (arrival / lambda) ** (1 / beta);
    if (time > end) return times;
    times.push(time);
  }
}

// MIL-HDBK-189 (section 6.3.1.6.4), reproduced as ReliaSoft's "Multiple Systems (Known
// Operating Times)" reference example: two prototypes tested to 300 cumulative hours,
// failures at the cumulative times below. Published: β 0.716, λ 0.454, demonstrated
// (instantaneous) MTBF 15.5 hours, Cramér-von Mises 0.091 against 0.218 at 5%.
const prototypes = [
  2.6, 16.5, 16.5, 17, 21.4, 29.1, 33.3, 56.5, 63.1, 70.6, 73, 77.7, 93.9, 95.5,
  98.1, 101.1, 132, 142.2, 147.7, 149, 167.2, 190.7, 193, 198.7, 251.9, 282.5,
  286.1,
];
// Crow (1974), three systems run together to 2000 hours. Published: β 0.453, and λ
// 0.362 per system by Crow's multiple-system estimate.
const crowSystems = [
  [1.2, 55.6, 72.7, 111.9, 121.9, 303.6, 326.9, 1568.4, 1913.5],
  [1.4, 35.0, 46.8, 65.9, 181.1, 712.6, 1005.7, 1029.9, 1675.7, 1787.5, 1867.0],
  [
    0.3, 32.6, 33.4, 241.7, 396.2, 444.4, 480.8, 588.9, 1043.9, 1136.1, 1288.1,
    1408.1, 1439.4, 1604.8,
  ],
];
/** An item that fails at each time and is back in service at once, observed to `end`. */
const history = (failures: number[], end: number): UptimeInterval[] => [
  ...failures.map((time, index) => ({
    start: index ? failures[index - 1] : 0,
    end: time,
    failed: true,
  })),
  { start: failures.at(-1) ?? 0, end, failed: false },
];

describe('the χ² distribution', () => {
  it('matches published quantiles from 1 to 40,000 degrees of freedom', () => {
    const cases: [number, number, number][] = [
      [0.05, 1, 0.003932140000019522],
      [0.995, 1, 7.879438576622417],
      [0.005, 2, 0.010025083647088564],
      [0.5, 2, 1.386294361119891],
      [0.1, 6, 2.2041306564986427],
      [0.95, 6, 12.591587243743977],
      [0.05, 54, 38.1162180624794],
      [0.95, 54, 72.15321616702309],
      [0.005, 200, 152.24099168737837],
      [0.9, 2000, 2081.46861602738],
      [0.005, 40000, 39275.202399946866],
      [0.995, 40000, 40732.3107553947],
    ];
    for (const [probability, freedom, expected] of cases)
      expect(
        chiSquareQuantile(probability, freedom) / expected - 1,
        `${probability} at ${freedom}`
      ).toBeCloseTo(0, 9);
  });

  it('refuses probabilities outside (0, 1) and degrees of freedom of 0', () => {
    for (const [probability, freedom] of [
      [0, 4],
      [1, 4],
      [NaN, 4],
      [0.5, 0],
    ])
      expect(() => chiSquareQuantile(probability, freedom)).toThrow(RangeError);
  });
});

describe('fleet operating time', () => {
  it('places each failure at the operating time the fleet had accumulated', () => {
    // A runs from 0 and fails at 40, is down until 45 and runs on to 100. B joins at 20,
    // fails at 60 and again at 90 after an immediate repair; it is retired at 95.
    const timeline = fleetTimeline([
      { start: 0, end: 40, failed: true },
      { start: 45, end: 100, failed: false },
      { start: 20, end: 60, failed: true },
      { start: 60, end: 90, failed: true },
      { start: 90, end: 95, failed: false },
      // Reported while the earlier failure was still under repair: no operating time.
      { start: 40, end: 38, failed: true },
    ]);
    expect(timeline).toEqual({
      total: 95 + 75,
      failures: [
        { time: 40 + 20, at: 40 },
        { time: 55 + 40, at: 60 },
        { time: 85 + 70, at: 90 },
      ],
    });
    expect(fleetTimeline([])).toEqual({ total: 0, failures: [] });
  });

  it('gives items run together the same shape as Crow’s multiple-system estimate', () => {
    const timeline = fleetTimeline(
      crowSystems.flatMap((failures) => history(failures, 2000))
    );
    expect(timeline.total).toBe(6000);
    const times = timeline.failures.map((failure) => failure.time);
    expect(times).toHaveLength(34);
    expect(times[0]).toBeCloseTo(0.9, 9);
    const fit = fitPowerLaw(times, timeline.total, 0.9)!;
    expect(fit.beta).toBeCloseTo(0.453, 3);
    // By time t the three systems have run 3t together: 3·λ₁t^β = λ(3t)^β.
    expect(fit.lambda * 3 ** (fit.beta - 1)).toBeCloseTo(0.36224, 5);
  });
});

describe('Crow-AMSAA fit', () => {
  it('reproduces the MIL-HDBK-189 time-terminated example', () => {
    const analysis = analyzeGrowth(prototypes, 300, 0.95);
    if (analysis.status !== 'fitted') throw new Error('expected a fit');
    const { fit, goodnessOfFit } = analysis;
    expect(fit.beta).toBeCloseTo(0.716, 3);
    expect(fit.lambda).toBeCloseTo(0.454, 3);
    expect(fit.betaUnbiased).toBeCloseTo((26 / 27) * fit.beta, 12);
    expect(1 / failureIntensity(fit)).toBeCloseTo(15.5, 1);
    expect(goodnessOfFit.statistic).toBeCloseTo(0.091, 3);
    expect(goodnessOfFit).toMatchObject({
      criticalValue: expect.closeTo(0.218, 3),
      significance: 0.05,
      rejected: false,
    });
    // 2nβ/β̂ is χ² on 54 degrees of freedom: the 95% interval just includes 1.
    expect(fit.betaLower).toBeCloseTo(0.4720720876792997, 9);
    expect(fit.betaUpper).toBeCloseTo(1.0107288070660394, 9);
    expect(fit.trend).toBe('steady');
    const ninety = fitPowerLaw(prototypes, 300, 0.9)!;
    expect(ninety.betaLower).toBeCloseTo(0.5056322876121858, 9);
    expect(ninety.betaUpper).toBeCloseTo(0.9571515119707361, 9);
    expect(ninety.trend).toBe('improving');
    // N(T) = λT^β reproduces the failures observed.
    expect(expectedFailures(fit, 0, 300)).toBeCloseTo(27, 9);
    expect(fit.lambda * 300 ** fit.beta).toBeCloseTo(27, 9);
  });

  it('projects expected failures and intensity from a fit', () => {
    // ReliaSoft, Crow-AMSAA examples: six systems as one of 2909 hours with 82 failures,
    // β 0.8939: 84.2892 failures expected by 3000 hours.
    const fleet: PowerLawFit = {
      start: 0,
      end: 2909,
      failures: 82,
      beta: 0.8939,
      lambda: 82 / 2909 ** 0.8939,
      betaLower: 0.7,
      betaUpper: 1.1,
      trend: 'steady',
      logLikelihood: 0,
    };
    expect(expectedFailures(fleet, 0, 3000)).toBeCloseTo(84.2892, 4);
    expect(expectedFailures(fleet, 2909, 3000)).toBeCloseTo(2.2892, 4);
    expect(failureIntensity(fleet)).toBeCloseTo(
      fleet.lambda * fleet.beta * 2909 ** (fleet.beta - 1),
      12
    );
    // A stretch starting later counts only its own failures from its start.
    const later = { ...fleet, start: 1000, failures: 40 };
    const lambda = 40 / (2909 ** 0.8939 - 1000 ** 0.8939);
    expect(expectedFailures(later, 1000, 2909)).toBeCloseTo(40, 9);
    expect(expectedFailures(later, 2909, 3000)).toBeCloseTo(
      lambda * (3000 ** 0.8939 - 2909 ** 0.8939),
      9
    );
    expect(failureIntensity(later)).toBeCloseTo(
      lambda * 0.8939 * 2909 ** -0.1061,
      12
    );
  });

  it('calls the trend from the interval for β', () => {
    expect(growthTrend(0.5, 0.99)).toBe('improving');
    expect(growthTrend(0.5, 1)).toBe('steady');
    expect(growthTrend(1, 1.8)).toBe('steady');
    expect(growthTrend(1.01, 1.8)).toBe('deteriorating');
  });

  it('reads Crow’s critical values, between and beyond the rows', () => {
    expect(cramerVonMisesCritical(2, 0.2)).toBe(0.138);
    expect(cramerVonMisesCritical(4, 0.05)).toBe(0.191);
    expect(cramerVonMisesCritical(17, 0.1)).toBe(0.171);
    expect(cramerVonMisesCritical(20, 0.01)).toBe(0.33);
    expect(cramerVonMisesCritical(25, 0.05)).toBeCloseTo(0.2175, 12);
    expect(cramerVonMisesCritical(80, 0.2)).toBeCloseTo(0.1285, 12);
    expect(cramerVonMisesCritical(20000, 0.01)).toBe(0.34);
    expect(() => cramerVonMisesCritical(1, 0.1)).toThrow(RangeError);
    expect(() => cramerVonMisesCritical(10, 0.15)).toThrow(RangeError);
  });

  it('measures the fit of a stretch that starts later through its own curve', () => {
    // Over (1, 4] with β = 1, failures at 2 and 3 sit at 1/3 and 2/3 of the stretch.
    expect(cramerVonMises([2, 3], 4, 1, 1)).toBeCloseTo(
      1 / 24 + (1 / 3 - 1 / 4) ** 2 + (2 / 3 - 3 / 4) ** 2,
      12
    );
    expect(cramerVonMises([2, 3], 4, 1)).toBeCloseTo(
      1 / 24 + (1 / 2 - 1 / 4) ** 2 + (3 / 4 - 3 / 4) ** 2,
      12
    );
  });

  it('needs three failures spread over the history', () => {
    expect(analyzeGrowth([], 100, 0.9)).toEqual({
      status: 'insufficient-data',
      failures: 0,
      reason: 'too-few-failures',
    });
    expect(analyzeGrowth([10, 20], 100, 0.9)).toMatchObject({
      reason: 'too-few-failures',
    });
    // Failures only at the end of the history: no time to grow over.
    expect(analyzeGrowth([100, 100, 100], 100, 0.9)).toMatchObject({
      status: 'insufficient-data',
      failures: 3,
      reason: 'no-spread',
    });
    expect(fitPowerLaw([100, 100, 100], 100, 0.9)).toBeNull();
    expect(analyzeGrowth([99.9, 99.95, 100], 100, 0.9)).toMatchObject({
      reason: 'no-spread',
    });
    // A burst at commissioning and years without a failure: β below 0.1.
    expect(analyzeGrowth([1e-4, 2e-4, 3e-4], 26000, 0.9)).toMatchObject({
      reason: 'implausible-shape',
    });
    expect(() =>
      analyzeGrowth(new Array(FAILURE_LIMIT + 1).fill(1), 2, 0.9)
    ).toThrow(RangeError);
  });
});

describe('simulated histories', () => {
  it('covers the true β at the stated confidence', () => {
    const next = uniform(20261101);
    for (const beta of [0.6, 1.4]) {
      let covered = 0;
      for (let run = 0; run < 1000; run += 1) {
        const fit = fitPowerLaw(simulate(beta, 25, 1000, next), 1000, 0.9)!;
        if (fit.betaLower <= beta && beta <= fit.betaUpper) covered += 1;
      }
      expect(covered / 1000).toBeGreaterThan(0.87);
      expect(covered / 1000).toBeLessThan(0.93);
    }
  });

  it('rejects a power law about as often as the significance level says', () => {
    const next = uniform(7);
    let rejected = 0;
    for (let run = 0; run < 1000; run += 1) {
      const analysis = analyzeGrowth(simulate(0.8, 30, 500, next), 500, 0.9);
      if (analysis.status === 'fitted' && analysis.goodnessOfFit.rejected)
        rejected += 1;
    }
    expect(rejected / 1000).toBeGreaterThan(0.07);
    expect(rejected / 1000).toBeLessThan(0.13);
  });

  it('rejects a history that is no power law', () => {
    // A steady rate that triples halfway through bends the log-log plot upwards.
    const next = uniform(99);
    const times = [
      ...simulate(1, 20, 500, next),
      ...simulate(1, 120, 1000, next).filter((time) => time > 500),
    ].sort((a, b) => a - b);
    const analysis = analyzeGrowth(times, 1000, 0.9);
    if (analysis.status !== 'fitted') throw new Error('expected a fit');
    expect(analysis.fit.trend).toBe('deteriorating');
    expect(analysis.goodnessOfFit.rejected).toBe(true);
    expect(analysis.goodnessOfFit.statistic).toBe(
      cramerVonMises(times, 1000, analysis.fit.betaUnbiased)
    );
  });
});

describe('change point', () => {
  /** A steady rate per unit time over [from, to), as failure times. */
  const steady = (rate: number, from: number, to: number, next: () => number) =>
    simulate(1, rate * (to - from), to - from, next).map((time) => from + time);

  /** 0.04 failures an hour for 1000 hours, then a quarter of that after a redesign. */
  const redesigned = () => {
    const next = uniform(1000);
    return [...steady(0.04, 0, 1000, next), ...steady(0.01, 1000, 4000, next)];
  };

  it('splits a history whose failure rate dropped, and reports both segments', () => {
    const times = redesigned();
    const analysis = analyzeGrowth(times, 4000, 0.9);
    if (analysis.status !== 'fitted' || !analysis.changePoint)
      throw new Error('expected a change point');
    const { changePoint } = analysis;
    const [before, after] = changePoint.segments;
    expect(analysis.fit.trend).toBe('improving');
    expect(changePoint.time).toBeGreaterThan(900);
    expect(changePoint.time).toBeLessThan(1100);
    expect(changePoint.time).toBe(times[changePoint.index - 1]);
    expect(changePoint.likelihoodRatio).toBeGreaterThan(
      Math.max(CHANGE_POINT_THRESHOLD, 3 * Math.log(times.length))
    );
    expect(changePoint.likelihoodRatio).toBeCloseTo(
      2 *
        (before.logLikelihood +
          after.logLikelihood -
          analysis.fit.logLikelihood),
      9
    );
    expect(before).toMatchObject({
      start: 0,
      end: changePoint.time,
      failures: changePoint.index,
    });
    expect(after).toMatchObject({
      start: changePoint.time,
      end: 4000,
      failures: times.length - changePoint.index,
    });
    // Each segment reproduces its own failures, and the later one solves Crow's
    // likelihood equation for a system observed from S to T.
    expect(expectedFailures(before, 0, before.end)).toBeCloseTo(
      before.failures,
      9
    );
    expect(expectedFailures(after, after.start, 4000)).toBeCloseTo(
      after.failures,
      9
    );
    const { beta, start: s } = after;
    const logs = times
      .slice(changePoint.index)
      .reduce((sum, time) => sum + Math.log(time), 0);
    expect(
      after.failures / beta +
        logs -
        (after.failures *
          (4000 ** beta * Math.log(4000) - s ** beta * Math.log(s))) /
          (4000 ** beta - s ** beta)
    ).toBeCloseTo(0, 6);
    // The rate now is the later segment's, near 0.01 an hour.
    expect(failureIntensity(after)).toBeGreaterThan(0.005);
    expect(failureIntensity(after)).toBeLessThan(0.02);
    // Approximate intervals: normal in ln β, with spread z/√n from time 0.
    expect(Math.log(before.betaUpper / before.beta)).toBeCloseTo(
      1.6448536269514722 / Math.sqrt(before.failures),
      9
    );
    expect(before.beta / before.betaLower).toBeCloseTo(
      before.betaUpper / before.beta,
      9
    );
    expect(after.betaLower).toBeLessThan(after.beta);
    expect(after.betaUpper).toBeGreaterThan(after.beta);
  });

  it('finds a rise in the failure rate that one power law cannot follow', () => {
    const next = uniform(99);
    const times = [
      ...steady(0.04, 0, 500, next),
      ...steady(0.24, 500, 1000, next),
    ];
    const analysis = analyzeGrowth(times, 1000, 0.9);
    if (analysis.status !== 'fitted') throw new Error('expected a fit');
    expect(analysis.goodnessOfFit.rejected).toBe(true);
    expect(analysis.changePoint!.time).toBeGreaterThan(450);
    expect(analysis.changePoint!.time).toBeLessThan(550);
  });

  it('rarely splits a single power law', () => {
    const next = uniform(5);
    let split = 0;
    for (let run = 0; run < 400; run += 1) {
      const times = simulate(0.7, 40, 1000, next);
      const fit = fitPowerLaw(times, 1000, 0.9)!;
      if (findChangePoint(times, 1000, fit, 0.9)) split += 1;
    }
    expect(split / 400).toBeLessThan(0.03);
  });

  it('lets no burst of failures at one moment pass for the last segment', () => {
    // Fifty failures 40 hours apart, then ten within one second at the very end. Split
    // off, the burst would make a last segment of β near 20.
    const steadyFailures = Array.from(
      { length: 50 },
      (_, index) => 40 * (index + 0.5)
    );
    const burst = Array.from(
      { length: 10 },
      (_, index) => 1999.999 + index * 1e-5
    );
    expect(
      analyzeGrowth([...steadyFailures, ...burst], 2000, 0.9)
    ).toMatchObject({ status: 'fitted', changePoint: null });
    // A burst at commissioning ends the first segment, and the steady rate after it is
    // the one that continues.
    const commissioning = analyzeGrowth(
      [
        ...Array.from({ length: 8 }, (_, index) => 0.001 + index * 1e-6),
        ...steadyFailures,
      ],
      2000,
      0.9
    );
    if (commissioning.status !== 'fitted' || !commissioning.changePoint)
      throw new Error('expected a change point');
    expect(commissioning.changePoint).toMatchObject({ index: 9, time: 20 });
    expect(failureIntensity(commissioning.changePoint.segments[1])).toBeCloseTo(
      0.025,
      2
    );
  });

  it('needs five failures a side and never separates equal times', () => {
    const few = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const fit = fitPowerLaw(few, 1000, 0.9)!;
    expect(findChangePoint(few, 1000, fit, 0.9)).toBeNull();
    // A second failure logged at the moment of the best split moves it past both.
    const times = redesigned();
    const { index, time } = (
      analyzeGrowth(times, 4000, 0.9) as {
        changePoint: ChangePoint;
      }
    ).changePoint;
    times.splice(index, 0, time);
    const tied = analyzeGrowth(times, 4000, 0.9);
    expect(tied).toMatchObject({ changePoint: { index: index + 1, time } });
  });
});
