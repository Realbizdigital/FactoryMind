/**
 * Two-parameter Weibull life data analysis and age-replacement optimisation. Pure
 * functions shared by the API and tests. Times are in any consistent unit (the API uses
 * hours in service); a suspension is a right-censored life that ended without failure.
 *
 * Two estimators are reported. Median-rank regression places failures at Bernard's
 * approximation of their median rank (Johnson's adjusted ranks when suspensions are
 * interleaved) and regresses ln t on ln(-ln(1 - F)). Maximum likelihood solves the
 * censored score equation for the shape and gives the scale in closed form. With few
 * failures the likelihood estimate of the shape is biased high, overstating wear-out,
 * and regression is the better small-sample estimator (Abernethy, The New Weibull
 * Handbook), so the likelihood fit becomes the headline only from 10 failures. A headline
 * shape outside 0.1-20 is not reported: real failure modes fall well inside it, and
 * shapes beyond it come from lives with almost no spread (one event logged as several
 * failures) or from data spanning many orders of magnitude.
 */
export type LifeObservation = { time: number; failed: boolean };
export type ProbabilityPoint = {
  time: number;
  /** Johnson's adjusted rank (mean order number) among all observations. */
  rank: number;
  /** Bernard's median rank estimate of the fraction failed by `time`. */
  unreliability: number;
};
export type RegressionFit = {
  beta: number;
  eta: number;
  /** Coefficient of determination of the probability plot. */
  rSquared: number;
  points: ProbabilityPoint[];
};
export type LikelihoodFit = {
  beta: number;
  eta: number;
  logLikelihood: number;
};
export type FailurePattern = 'infant-mortality' | 'random' | 'wear-out';
export type FitMethod = 'median-rank-regression' | 'maximum-likelihood';
type Counts = { failures: number; suspensions: number; excluded: number };
export type LifeAnalysis = Counts &
  (
    | {
        status: 'insufficient-data';
        reason: 'too-few-failures' | 'no-spread' | 'implausible-shape';
      }
    | {
        status: 'fitted';
        regression: RegressionFit;
        likelihood: LikelihoodFit | null;
        method: FitMethod;
        beta: number;
        eta: number;
        /** Mean time to failure. */
        mttf: number;
        /** Age by which 10% of items have failed. */
        b10: number;
        pattern: FailurePattern;
      }
  );
export type ReplacementCosts = { preventive: number; corrective: number };
export type ReplacementPlan = { runToFailureCostRate: number } & (
  | {
      recommended: true;
      interval: number;
      costRate: number;
      savingPercent: number;
      reliabilityAtInterval: number;
    }
  | {
      recommended: false;
      reason:
        'no-wear-out' | 'failure-not-costlier' | 'no-saving' | 'too-short';
    }
);

export const MINIMUM_FAILURES = 3;
export const LIKELIHOOD_MINIMUM_FAILURES = 10;
export const OBSERVATION_LIMIT = 100000;
/** The likelihood equation is solved only in this range. */
const SHAPE_RANGE: [number, number] = [0.01, 100];
/** Headline shapes outside this range mark degenerate data rather than a failure mode. */
export const PLAUSIBLE_SHAPE = { minimum: 0.1, maximum: 20 } as const;
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Γ(x) for x > 0 by the Lanczos approximation (g = 7), about 15 significant digits. */
export function logGamma(x: number): number {
  if (!(x > 0) || !Number.isFinite(x))
    throw new RangeError('logGamma requires a finite positive argument');
  if (x < 0.5)
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let sum = LANCZOS[0];
  for (let index = 1; index < LANCZOS.length; index += 1)
    sum += LANCZOS[index] / (z + index);
  const t = z + 7.5;
  return (
    0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum)
  );
}

/** Probability that an item survives to `time`. */
export function reliability(beta: number, eta: number, time: number) {
  return Math.exp(-((time / eta) ** beta));
}

/** Mean life, η·Γ(1 + 1/β). */
export function meanLife(beta: number, eta: number) {
  return eta * Math.exp(logGamma(1 + 1 / beta));
}

/** Age by which `fraction` of items have failed: 0.1 gives the B10 life. */
export function percentileLife(beta: number, eta: number, fraction: number) {
  return eta * (-Math.log(1 - fraction)) ** (1 / beta);
}

export function failurePattern(beta: number): FailurePattern {
  if (beta < 0.95) return 'infant-mortality';
  return beta > 1.05 ? 'wear-out' : 'random';
}

function usable(observations: LifeObservation[]) {
  return observations.filter(
    (observation) => Number.isFinite(observation.time) && observation.time > 0
  );
}

/**
 * Plotting positions of the failures. Observations are ordered by time with failures
 * before suspensions at equal times, since a suspension at that age survived it.
 * Johnson's increment (N + 1 - previous rank) / (1 + reverse rank) spreads the
 * probability mass of each suspension over the failures that follow it.
 */
export function adjustedRanks(
  observations: LifeObservation[]
): ProbabilityPoint[] {
  const ordered = usable(observations).sort(
    (a, b) => a.time - b.time || Number(b.failed) - Number(a.failed)
  );
  const total = ordered.length;
  const points: ProbabilityPoint[] = [];
  let rank = 0;
  ordered.forEach((observation, index) => {
    if (!observation.failed) return;
    rank += (total + 1 - rank) / (1 + total - index);
    points.push({
      time: observation.time,
      rank,
      unreliability: (rank - 0.3) / (total + 0.4),
    });
  });
  return points;
}

/**
 * Median-rank regression of X on Y: ln t = ln η + (1/β)·ln(-ln(1 - F)). Returns null
 * when the failure times have no spread, because the shape is then unbounded.
 */
export function fitRegression(
  observations: LifeObservation[]
): RegressionFit | null {
  const points = adjustedRanks(observations);
  if (points.length < 2) return null;
  // Logarithms relative to the longest failure keep huge times well inside range.
  const reference = Math.log(points[points.length - 1].time);
  const xs = points.map((point) => Math.log(point.time) - reference);
  const ys = points.map((point) =>
    Math.log(-Math.log(1 - point.unreliability))
  );
  const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let index = 0; index < xs.length; index += 1) {
    sxx += (xs[index] - meanX) ** 2;
    syy += (ys[index] - meanY) ** 2;
    sxy += (xs[index] - meanX) * (ys[index] - meanY);
  }
  if (!(sxx > 0)) return null;
  const slope = sxy / syy;
  const beta = 1 / slope;
  const eta = Math.exp(reference + meanX - slope * meanY);
  if (!Number.isFinite(eta) || !(eta > 0)) return null;
  return { beta, eta, rSquared: (sxy * sxy) / (sxx * syy), points };
}

/**
 * Maximum-likelihood fit with right censoring. The shape solves
 * Σ tᵢ^β ln tᵢ / Σ tᵢ^β - 1/β - (1/r) Σ_failures ln tᵢ = 0, which increases with β,
 * by Newton steps safeguarded with bisection; then η^β = Σ tᵢ^β / r. Times are taken
 * relative to the longest one, in logarithms, so that tᵢ^β cannot overflow. Null when
 * the root lies outside 0.01 < β < 100 or there are no failures.
 */
export function fitLikelihood(
  observations: LifeObservation[]
): LikelihoodFit | null {
  const lives = usable(observations);
  const failures = lives.filter((observation) => observation.failed);
  if (!failures.length) return null;
  const longest = Math.max(...lives.map((observation) => observation.time));
  const relative = (observation: LifeObservation) =>
    Math.log(observation.time) - Math.log(longest);
  const logs = lives.map(relative);
  const failureLogMean =
    failures.reduce((sum, observation) => sum + relative(observation), 0) /
    failures.length;
  const moments = (beta: number) => {
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    for (const value of logs) {
      const weight = Math.exp(beta * value);
      s0 += weight;
      s1 += weight * value;
      s2 += weight * value * value;
    }
    return { s0, s1, s2 };
  };
  const score = (beta: number) => {
    const { s0, s1, s2 } = moments(beta);
    const mean = s1 / s0;
    return {
      value: mean - 1 / beta - failureLogMean,
      slope: s2 / s0 - mean * mean + 1 / (beta * beta),
    };
  };
  let [low, high] = SHAPE_RANGE;
  if (score(low).value > 0 || score(high).value < 0) return null;
  let beta = 1;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const { value, slope } = score(beta);
    if (value < 0) low = beta;
    else high = beta;
    let next = beta - value / slope;
    if (!(next > low && next < high)) next = Math.sqrt(low * high);
    const settled = Math.abs(next - beta) <= 1e-12 * beta;
    beta = next;
    if (settled) break;
  }
  const r = failures.length;
  const scaledEta = (moments(beta).s0 / r) ** (1 / beta);
  // The density in original units carries a 1/longest factor for every failure.
  const logLikelihood =
    r * Math.log(beta) -
    r * beta * Math.log(scaledEta) +
    (beta - 1) * failureLogMean * r -
    r -
    r * Math.log(longest);
  return { beta, eta: scaledEta * longest, logLikelihood };
}

/**
 * Fit both estimators and choose the headline one. Fewer than 3 failures is not enough,
 * and neither is a headline shape outside PLAUSIBLE_SHAPE.
 */
export function analyzeLife(observations: LifeObservation[]): LifeAnalysis {
  if (observations.length > OBSERVATION_LIMIT)
    throw new RangeError(
      `Weibull analysis accepts at most ${OBSERVATION_LIMIT} observations`
    );
  const lives = usable(observations);
  const failures = lives.filter((observation) => observation.failed).length;
  const counts: Counts = {
    failures,
    suspensions: lives.length - failures,
    excluded: observations.length - lives.length,
  };
  if (failures < MINIMUM_FAILURES)
    return {
      ...counts,
      status: 'insufficient-data',
      reason: 'too-few-failures',
    };
  const regression = fitRegression(lives);
  if (!regression)
    return { ...counts, status: 'insufficient-data', reason: 'no-spread' };
  const likelihood = fitLikelihood(lives);
  const useLikelihood =
    likelihood !== null && failures >= LIKELIHOOD_MINIMUM_FAILURES;
  const { beta, eta } = useLikelihood ? likelihood : regression;
  if (!(beta <= PLAUSIBLE_SHAPE.maximum))
    return { ...counts, status: 'insufficient-data', reason: 'no-spread' };
  if (!(beta >= PLAUSIBLE_SHAPE.minimum))
    return {
      ...counts,
      status: 'insufficient-data',
      reason: 'implausible-shape',
    };
  return {
    ...counts,
    status: 'fitted',
    regression,
    likelihood,
    method: useLikelihood ? 'maximum-likelihood' : 'median-rank-regression',
    beta,
    eta,
    mttf: meanLife(beta, eta),
    b10: percentileLife(beta, eta, 0.1),
    pattern: failurePattern(beta),
  };
}

/** ∫₀ᵀ R(t) dt by composite Simpson's rule over an even number of intervals. */
export function survivalIntegral(
  beta: number,
  eta: number,
  upTo: number,
  intervals = 128
) {
  const steps = intervals + (intervals % 2);
  const width = upTo / steps;
  let sum = 1 + reliability(beta, eta, upTo);
  for (let index = 1; index < steps; index += 1)
    sum += (index % 2 ? 4 : 2) * reliability(beta, eta, index * width);
  return (sum * width) / 3;
}

/**
 * Long-run cost per unit time of replacing at age `age` or at failure, whichever comes
 * first: (Cp·R(T) + Cf·(1 - R(T))) / ∫₀ᵀ R(t) dt.
 */
export function costRate(
  beta: number,
  eta: number,
  costs: ReplacementCosts,
  age: number
) {
  const survival = reliability(beta, eta, age);
  return (
    (costs.preventive * survival + costs.corrective * (1 - survival)) /
    survivalIntegral(beta, eta, age)
  );
}

const GRID_POINTS = 400;
const GOLDEN = (Math.sqrt(5) - 1) / 2;
/** Smaller savings are within the uncertainty of the fit and the costs. */
export const MINIMUM_SAVING_PERCENT = 1;

/**
 * The age-replacement interval with the lowest cost rate. Only the wear-out pattern
 * (β above 1.05) with a failure dearer than a planned replacement is considered: closer
 * to 1 the gain rests on a shape the data cannot tell from random failure, which the
 * interpretation says replacement does not help. Running to failure costs Cf / MTTF. The
 * search runs in units of η over a logarithmic grid from 1e-9·η to the age that one item
 * in a billion survives, then narrows the best cell by golden section. An optimum at
 * either end of that range or shorter than `shortest` (in the unit of η) is too short or
 * long to trust, and one saving under 1% is not worth a schedule.
 */
export function optimalReplacement(
  beta: number,
  eta: number,
  costs: ReplacementCosts,
  shortest = 0
): ReplacementPlan {
  const runToFailureCostRate = costs.corrective / meanLife(beta, eta);
  if (failurePattern(beta) !== 'wear-out')
    return { runToFailureCostRate, recommended: false, reason: 'no-wear-out' };
  if (!(costs.corrective > costs.preventive))
    return {
      runToFailureCostRate,
      recommended: false,
      reason: 'failure-not-costlier',
    };
  const rate = (age: number) => costRate(beta, 1, costs, age);
  const lowest = 1e-9;
  const highest = Math.log(1e9) ** (1 / beta);
  const ratio = (highest / lowest) ** (1 / GRID_POINTS);
  const grid = Array.from(
    { length: GRID_POINTS + 1 },
    (_, index) => lowest * ratio ** index
  );
  const rates = grid.map(rate);
  const best = rates.indexOf(Math.min(...rates));
  if (best === GRID_POINTS)
    return { runToFailureCostRate, recommended: false, reason: 'no-saving' };
  if (best === 0)
    return { runToFailureCostRate, recommended: false, reason: 'too-short' };
  let low = grid[Math.max(0, best - 1)];
  let high = grid[best + 1];
  for (let iteration = 0; iteration < 200; iteration += 1) {
    if (high - low <= 1e-12 * high) break;
    const left = high - GOLDEN * (high - low);
    const right = low + GOLDEN * (high - low);
    if (rate(left) <= rate(right)) high = right;
    else low = left;
  }
  const age = (low + high) / 2;
  if (age * eta < shortest)
    return { runToFailureCostRate, recommended: false, reason: 'too-short' };
  const normalisedRate = rate(age);
  const costRateAtOptimum = normalisedRate / eta;
  const savingPercent = (1 - costRateAtOptimum / runToFailureCostRate) * 100;
  if (!(savingPercent >= MINIMUM_SAVING_PERCENT))
    return { runToFailureCostRate, recommended: false, reason: 'no-saving' };
  return {
    runToFailureCostRate,
    recommended: true,
    interval: age * eta,
    costRate: costRateAtOptimum,
    savingPercent,
    reliabilityAtInterval: reliability(beta, 1, age),
  };
}
