import { logGamma } from './weibull';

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
