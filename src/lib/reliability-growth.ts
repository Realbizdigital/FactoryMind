/**
 * Reliability growth by the Crow-AMSAA model. Failures of a repairable system, or of a
 * fleet put on one cumulative operating-time axis, form a non-homogeneous Poisson
 * process with expected cumulative failures N(t) = λ·t^β and failure intensity
 * λβ·t^(β-1). β below 1 means failures are becoming rarer as operating time builds up
 * (reliability growth), 1 a steady rate and above 1 deterioration. Pure functions shared
 * by the API and tests; times are in any consistent unit (the API uses operating hours).
 *
 * Estimation follows MIL-HDBK-189C for time-terminated data, observed from 0 to T:
 * β̂ = n / Σ ln(T/tᵢ) and λ̂ = n / T^β̂. Given n failures the logarithms ln(T/tᵢ) are
 * exponential with rate β, so 2nβ/β̂ is χ² with 2n degrees of freedom, which gives an
 * exact confidence interval for β. Goodness of fit is Crow's Cramér-von Mises test with
 * the unbiased (n - 1)/n·β̂ and his critical values. A history whose rate changed
 * abruptly, after a design change or a new maintenance regime, is split at the failure
 * where two power laws fit markedly better than one.
 */
import { logGamma, PLAUSIBLE_SHAPE } from './weibull';

export type GrowthTrend = 'improving' | 'steady' | 'deteriorating';
export const CONFIDENCE_LEVELS = [0.8, 0.9, 0.95, 0.99] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];
/** A power law fitted to the failures in (start, end]; start is 0 for a whole history. */
export type PowerLawFit = {
  start: number;
  end: number;
  failures: number;
  beta: number;
  lambda: number;
  betaLower: number;
  betaUpper: number;
  trend: GrowthTrend;
  logLikelihood: number;
};
export type GoodnessOfFit = {
  /** Crow's Cramér-von Mises statistic C²_M. */
  statistic: number;
  criticalValue: number;
  significance: number;
  /** The power law is rejected at this significance level. */
  rejected: boolean;
};
export type ChangePoint = {
  /** Failures in the first segment, which ends at the last of them. */
  index: number;
  time: number;
  /** 2(ℓ₁ + ℓ₂ - ℓ): twice the log-likelihood gained over a single power law. */
  likelihoodRatio: number;
  segments: [PowerLawFit, PowerLawFit];
};
export type GrowthAnalysis =
  | {
      status: 'insufficient-data';
      failures: number;
      reason: 'too-few-failures' | 'no-spread' | 'implausible-shape';
    }
  | {
      status: 'fitted';
      failures: number;
      fit: PowerLawFit & { betaUnbiased: number };
      goodnessOfFit: GoodnessOfFit;
      changePoint: ChangePoint | null;
    };
export type UptimeInterval = { start: number; end: number; failed: boolean };
export type FleetTimeline = {
  /** Operating time accumulated over all intervals. */
  total: number;
  /** In order: operating time accumulated when each failure happened, and when it did. */
  failures: { time: number; at: number }[];
};

export const MINIMUM_FAILURES = 3;
export const FAILURE_LIMIT = 100000;
export const CHANGE_POINT_MINIMUM_SEGMENT = 5;
export const CHANGE_POINT_THRESHOLD = 16;
/** The shape equation of a later stretch is solved only in this range. */
const SHAPE_SEARCH: [number, number] = [0.01, 100];
/** Two-sided standard normal quantiles for the segment intervals. */
const NORMAL_QUANTILE: Record<ConfidenceLevel, number> = {
  0.8: 1.2815515655446004,
  0.9: 1.6448536269514722,
  0.95: 1.959963984540054,
  0.99: 2.5758293035489004,
};
/** The significance level of the goodness-of-fit tests at a confidence level. */
const significanceOf = (confidence: ConfidenceLevel) =>
  Number((1 - confidence).toFixed(2));
const plausible = (beta: number) =>
  beta >= PLAUSIBLE_SHAPE.minimum && beta <= PLAUSIBLE_SHAPE.maximum;

/**
 * Puts the failures of several items on one cumulative operating-time axis, the
 * equivalent single system of MIL-HDBK-189: each failure is placed at the operating
 * time the whole fleet had accumulated when it happened, and the axis ends at the total.
 * Intervals are an item's operating periods in calendar time, ending in a failure or
 * not; one item's intervals must not overlap. Intervals of no length are left out, with
 * their failures. Calendar times only order events, so any unit works.
 */
export function fleetTimeline(intervals: UptimeInterval[]): FleetTimeline {
  const edges: { at: number; change: number }[] = [];
  const failures: number[] = [];
  for (const interval of intervals) {
    if (!(interval.end > interval.start)) continue;
    edges.push(
      { at: interval.start, change: 1 },
      { at: interval.end, change: -1 }
    );
    if (interval.failed) failures.push(interval.end);
  }
  edges.sort((a, b) => a.at - b.at);
  failures.sort((a, b) => a - b);
  const timeline: FleetTimeline['failures'] = [];
  let running = 0;
  let accumulated = 0;
  let previous = edges.length ? edges[0].at : 0;
  let next = 0;
  for (const edge of edges) {
    // A failure ends its own interval, so it is placed before that interval stops.
    for (; next < failures.length && failures[next] <= edge.at; next += 1)
      timeline.push({
        time: accumulated + running * (failures[next] - previous),
        at: failures[next],
      });
    accumulated += running * (edge.at - previous);
    previous = edge.at;
    running += edge.change;
  }
  return { total: accumulated, failures: timeline };
}

/** Regularized lower incomplete gamma P(a, x): series below a + 1, continued fraction above. */
export function regularizedGamma(a: number, x: number) {
  if (!(x > 0)) return 0;
  const logPrefix = a * Math.log(x) - x - logGamma(a);
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n < 100000 && term > sum * 1e-17; n += 1) {
      term *= x / (a + n);
      sum += term;
    }
    return Math.min(1, sum * Math.exp(logPrefix));
  }
  // Modified Lentz evaluation of the continued fraction for Q(a, x) = 1 - P(a, x).
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let fraction = d;
  for (let n = 1; n < 100000; n += 1) {
    const an = -n * (n - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    fraction *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.max(0, 1 - Math.exp(logPrefix) * fraction);
}

/**
 * The value below which a χ² variable with `freedom` degrees of freedom falls with
 * probability `probability`: Newton steps on P(ν/2, x/2), safeguarded by bisection.
 */
export function chiSquareQuantile(probability: number, freedom: number) {
  if (!(probability > 0 && probability < 1) || !(freedom > 0))
    throw new RangeError(
      'chiSquareQuantile needs a probability in (0, 1) and positive degrees of freedom'
    );
  const a = freedom / 2;
  let low = 0;
  let high = Math.max(1, a);
  while (regularizedGamma(a, high) < probability) {
    low = high;
    high *= 2;
  }
  let x = Math.min(Math.max(a, low), high);
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const error = regularizedGamma(a, x) - probability;
    if (error < 0) low = x;
    else high = x;
    const density = Math.exp((a - 1) * Math.log(x) - x - logGamma(a));
    let next = x - error / density;
    if (!(next > low && next < high)) next = (low + high) / 2;
    const settled = Math.abs(next - x) <= 1e-14 * x;
    x = next;
    if (settled) break;
  }
  return 2 * x;
}

export function growthTrend(betaLower: number, betaUpper: number): GrowthTrend {
  if (betaUpper < 1) return 'improving';
  return betaLower > 1 ? 'deteriorating' : 'steady';
}

type Stretch = {
  beta: number;
  lambda: number;
  logLikelihood: number;
  /** Observed information for β, the negative slope of the score at the estimate. */
  information: number;
};

/**
 * Maximum-likelihood fit of n failures in (S, T], given L = Σ ln(tᵢ/T). With λ at its
 * estimate n / (T^β - S^β), the log-likelihood is
 * n ln n - n ln(1 - (S/T)^β) + n ln β + (β - 1)·L - n ln T - n. From S = 0 the shape
 * is -n / L; otherwise it solves n/β + L + n·s / (e^(-βs) - 1) = 0 with s = ln(S/T), a
 * score that falls with β, by Newton steps safeguarded with bisection. Null when the
 * root lies outside 0.01 < β < 100 or the failures leave the shape unbounded.
 */
function solveStretch(
  failures: number,
  logSum: number,
  start: number,
  end: number
): Stretch | null {
  const s = Math.log(start / end);
  const score = (beta: number) => {
    let value = failures / beta + logSum;
    let slope = -failures / beta ** 2;
    if (start > 0) {
      const above = Math.expm1(-beta * s);
      value += (failures * s) / above;
      // e^(-βs) / (e^(-βs) - 1)² without overflow when -βs is large.
      slope += (failures * s * s) / (above * -Math.expm1(beta * s));
    }
    return { value, slope };
  };
  let beta: number;
  if (start > 0) {
    let [low, high] = SHAPE_SEARCH;
    if (!(score(low).value > 0 && score(high).value < 0)) return null;
    beta = 1;
    for (let iteration = 0; iteration < 100; iteration += 1) {
      const { value, slope } = score(beta);
      if (value > 0) low = beta;
      else high = beta;
      let next = beta - value / slope;
      if (!(next > low && next < high)) next = Math.sqrt(low * high);
      const settled = Math.abs(next - beta) <= 1e-12 * beta;
      beta = next;
      if (settled) break;
    }
  } else {
    if (!(logSum < 0)) return null;
    beta = -failures / logSum;
  }
  const span = start > 0 ? -Math.expm1(beta * s) : 1;
  return {
    beta,
    lambda: (failures * Math.exp(-beta * Math.log(end))) / span,
    logLikelihood:
      failures * Math.log(failures) -
      failures * Math.log(span) +
      failures * Math.log(beta) +
      (beta - 1) * logSum -
      failures * Math.log(end) -
      failures,
    information: -score(beta).slope,
  };
}

function powerLaw(
  stretch: Stretch,
  failures: number,
  start: number,
  end: number,
  [betaLower, betaUpper]: [number, number]
): PowerLawFit {
  return {
    start,
    end,
    failures,
    beta: stretch.beta,
    lambda: stretch.lambda,
    betaLower,
    betaUpper,
    trend: growthTrend(betaLower, betaUpper),
    logLikelihood: stretch.logLikelihood,
  };
}

/**
 * Time-terminated maximum-likelihood fit of failures at `times` (ascending, above 0)
 * observed from 0 to `end`, with the exact interval for β at `confidence`. Null when
 * every failure falls at `end`, which leaves the shape unbounded.
 */
export function fitPowerLaw(
  times: number[],
  end: number,
  confidence: ConfidenceLevel
): PowerLawFit | null {
  let logSum = 0;
  for (const time of times) logSum += Math.log(time / end);
  const stretch = solveStretch(times.length, logSum, 0, end);
  if (!stretch) return null;
  const freedom = 2 * times.length;
  const bound = (probability: number) =>
    (stretch.beta * chiSquareQuantile(probability, freedom)) / freedom;
  return powerLaw(stretch, times.length, 0, end, [
    bound((1 - confidence) / 2),
    bound((1 + confidence) / 2),
  ]);
}

/**
 * The split of the history into two power laws, at a failure, that fits best: the first
 * over (0, τ], the second over (τ, T] on the same time axis. It is reported only when
 * the likelihood-ratio statistic 2(ℓ₁ + ℓ₂ - ℓ) exceeds both the BIC penalty 3·ln n for
 * the three extra parameters and 16, which single power laws of 10 to 1,000 failures
 * pass about 1% of the time in simulation: BIC alone would flag 5-9% of short histories.
 * Each segment needs 5 failures and a plausible shape, equal times are never split, and
 * the later segment of the best split must pass the Cramér-von Mises test at the
 * significance of the whole fit (with its maximum-likelihood shape, approximately).
 * Segment intervals for β are approximate, normal in ln β from the observed information,
 * since the change point is itself estimated. Prefix sums of ln t keep the search linear.
 */
export function findChangePoint(
  times: number[],
  end: number,
  whole: PowerLawFit,
  confidence: ConfidenceLevel
): ChangePoint | null {
  const n = times.length;
  if (n < 2 * CHANGE_POINT_MINIMUM_SEGMENT) return null;
  const prefix = [0];
  for (const time of times)
    prefix.push(prefix[prefix.length - 1] + Math.log(time));
  let best: {
    count: number;
    ratio: number;
    first: Stretch;
    second: Stretch;
  } | null = null;
  for (
    let count = CHANGE_POINT_MINIMUM_SEGMENT;
    count <= n - CHANGE_POINT_MINIMUM_SEGMENT;
    count += 1
  ) {
    const split = times[count - 1];
    if (times[count] === split) continue;
    const later = n - count;
    const first = solveStretch(
      count,
      prefix[count] - count * Math.log(split),
      0,
      split
    );
    const second = solveStretch(
      later,
      prefix[n] - prefix[count] - later * Math.log(end),
      split,
      end
    );
    if (!first || !second || !plausible(first.beta) || !plausible(second.beta))
      continue;
    const ratio =
      2 * (first.logLikelihood + second.logLikelihood - whole.logLikelihood);
    if (!best || ratio > best.ratio) best = { count, ratio, first, second };
  }
  if (
    !best ||
    !(best.ratio > Math.max(CHANGE_POINT_THRESHOLD, 3 * Math.log(n)))
  )
    return null;
  const split = times[best.count - 1];
  // The later stretch sets the current rate and the projection, so it must be a power
  // law itself: a burst of failures at one moment would otherwise pass for a steep
  // last segment and multiply the projection many times over.
  const later = times.slice(best.count);
  if (
    cramerVonMises(later, end, best.second.beta, split) >
    cramerVonMisesCritical(later.length, significanceOf(confidence))
  )
    return null;
  const z = NORMAL_QUANTILE[confidence];
  const interval = (stretch: Stretch): [number, number] => {
    const spread = z / (stretch.beta * Math.sqrt(stretch.information));
    return [stretch.beta * Math.exp(-spread), stretch.beta * Math.exp(spread)];
  };
  return {
    index: best.count,
    time: split,
    likelihoodRatio: best.ratio,
    segments: [
      powerLaw(best.first, best.count, 0, split, interval(best.first)),
      powerLaw(best.second, n - best.count, split, end, interval(best.second)),
    ],
  };
}

/** Expected failures of a fitted stretch between `from` (not before its start) and `to`. */
export function expectedFailures(fit: PowerLawFit, from: number, to: number) {
  // (t/T)^β, computed in logarithms so that t^β cannot overflow.
  const scaled = (time: number) =>
    time > 0 ? Math.exp(fit.beta * Math.log(time / fit.end)) : 0;
  const span = 1 - scaled(fit.start);
  return from > 0
    ? (fit.failures *
        scaled(from) *
        Math.expm1(fit.beta * Math.log(to / from))) /
        span
    : (fit.failures * scaled(to)) / span;
}

/** Failure intensity λβ·t^(β-1) of a fitted stretch at time `at`; its inverse is the instantaneous MTBF. */
export function failureIntensity(fit: PowerLawFit, at = fit.end) {
  const span = 1 - (fit.start > 0 ? (fit.start / fit.end) ** fit.beta : 0);
  return (
    (fit.failures * fit.beta * Math.exp(fit.beta * Math.log(at / fit.end))) /
    (at * span)
  );
}

/**
 * Crow's table of critical values of C²_M (Crow 1974; MIL-HDBK-189, IEC 61164) for M
 * failures, by significance level. Rows past 20 are sparse because the values settle.
 */
const CRAMER_VON_MISES_CRITICAL: Record<number, number[]> = {
  // significance:  0.20   0.10   0.05   0.01
  2: [0.138, 0.162, 0.175, 0.186],
  3: [0.121, 0.154, 0.184, 0.23],
  4: [0.121, 0.155, 0.191, 0.28],
  5: [0.121, 0.16, 0.199, 0.3],
  6: [0.123, 0.162, 0.204, 0.31],
  7: [0.124, 0.165, 0.208, 0.32],
  8: [0.124, 0.165, 0.21, 0.32],
  9: [0.125, 0.167, 0.212, 0.32],
  10: [0.125, 0.167, 0.212, 0.32],
  11: [0.126, 0.169, 0.214, 0.32],
  12: [0.126, 0.169, 0.214, 0.32],
  13: [0.126, 0.169, 0.214, 0.33],
  14: [0.126, 0.169, 0.214, 0.33],
  15: [0.126, 0.169, 0.215, 0.33],
  16: [0.127, 0.171, 0.216, 0.33],
  17: [0.127, 0.171, 0.217, 0.33],
  18: [0.127, 0.171, 0.217, 0.33],
  19: [0.127, 0.171, 0.217, 0.33],
  20: [0.128, 0.172, 0.217, 0.33],
  30: [0.128, 0.172, 0.218, 0.33],
  60: [0.128, 0.173, 0.22, 0.33],
  100: [0.129, 0.173, 0.22, 0.34],
};
const CRITICAL_ROWS = Object.keys(CRAMER_VON_MISES_CRITICAL).map(Number);
const SIGNIFICANCE_COLUMNS = [0.2, 0.1, 0.05, 0.01];

/**
 * The critical value of C²_M at a significance level of the table (0.2, 0.1, 0.05 or
 * 0.01), interpolated linearly between rows and held at the last row beyond 100.
 */
export function cramerVonMisesCritical(failures: number, significance: number) {
  const column = SIGNIFICANCE_COLUMNS.findIndex(
    (level) => Math.abs(level - significance) < 1e-9
  );
  if (column < 0 || !(failures >= 2))
    throw new RangeError(
      'Critical values exist from 2 failures at significance 0.2, 0.1, 0.05 or 0.01'
    );
  const value = (row: number) => CRAMER_VON_MISES_CRITICAL[row][column];
  const above = CRITICAL_ROWS.findIndex((row) => row >= failures);
  if (above < 0) return value(CRITICAL_ROWS[CRITICAL_ROWS.length - 1]);
  const upper = CRITICAL_ROWS[above];
  if (upper === failures) return value(upper);
  const lower = CRITICAL_ROWS[above - 1];
  return (
    value(lower) +
    ((value(upper) - value(lower)) * (failures - lower)) / (upper - lower)
  );
}

/**
 * Crow's Cramér-von Mises statistic: the failures of a stretch over (S, T], mapped
 * through its fitted cumulative curve to zᵢ = ((tᵢ/T)^β - (S/T)^β) / (1 - (S/T)^β), are
 * compared with evenly spaced values, C²_M = 1/(12M) + Σ (zᵢ - (2i - 1)/(2M))². For a
 * whole time-terminated history S = 0, M = n and β is the unbiased β̄.
 */
export function cramerVonMises(
  times: number[],
  end: number,
  beta: number,
  start = 0
) {
  const m = times.length;
  const floor = start > 0 ? Math.exp(beta * Math.log(start / end)) : 0;
  let statistic = 1 / (12 * m);
  times.forEach((time, index) => {
    const fraction =
      (Math.exp(beta * Math.log(time / end)) - floor) / (1 - floor);
    statistic += (fraction - (2 * index + 1) / (2 * m)) ** 2;
  });
  return statistic;
}

/**
 * Crow-AMSAA analysis of failures at `times` (ascending, above 0) over a history that
 * ends at `end`. Fewer than 3 failures is not enough. Failures crowded at either end of
 * the history give a shape outside the plausible range of the Weibull analysis, which
 * marks a burst of failures (or one event recorded as several) rather than a trend.
 * From 10 failures the history is also searched for a change point.
 */
export function analyzeGrowth(
  times: number[],
  end: number,
  confidence: ConfidenceLevel
): GrowthAnalysis {
  const failures = times.length;
  if (failures > FAILURE_LIMIT)
    throw new RangeError(
      `Reliability growth accepts at most ${FAILURE_LIMIT} failures`
    );
  if (failures < MINIMUM_FAILURES)
    return {
      status: 'insufficient-data',
      failures,
      reason: 'too-few-failures',
    };
  const fit = fitPowerLaw(times, end, confidence);
  if (!fit || !(fit.beta <= PLAUSIBLE_SHAPE.maximum))
    return { status: 'insufficient-data', failures, reason: 'no-spread' };
  if (!(fit.beta >= PLAUSIBLE_SHAPE.minimum))
    return {
      status: 'insufficient-data',
      failures,
      reason: 'implausible-shape',
    };
  const betaUnbiased = ((failures - 1) / failures) * fit.beta;
  const statistic = cramerVonMises(times, end, betaUnbiased);
  const significance = significanceOf(confidence);
  const criticalValue = cramerVonMisesCritical(failures, significance);
  return {
    status: 'fitted',
    failures,
    fit: { ...fit, betaUnbiased },
    goodnessOfFit: {
      statistic,
      criticalValue,
      significance,
      rejected: statistic > criticalValue,
    },
    changePoint: findChangePoint(times, end, fit, confidence),
  };
}
