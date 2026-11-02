/**
 * Robust statistics for recorded telemetry. Pure functions shared by the API and tests.
 *
 * Outliers use the modified z-score of Iglewicz and Hoaglin: 0.6745 * (x - median) / MAD.
 * When more than half of the readings are identical the MAD is zero, so the mean absolute
 * deviation around the median (scaled by 1.2533 to estimate a standard deviation) is used.
 */
export type Point = { at: string; value: number };
export type Anomaly = Point & { score: number; direction: 'high' | 'low' };
export type Baseline = {
  count: number;
  median: number | null;
  spread: number | null;
  method: 'mad' | 'mean-absolute-deviation' | 'constant' | 'insufficient';
};
export type Trend = {
  slopePerHour: number;
  intercept: number;
  rSquared: number;
  projectedCrossingAt: string | null;
};

export const MINIMUM_BASELINE = 8;
const MAD_SCALE = 0.6745;
const MEAN_AD_SCALE = 1.2533141373155;

export function median(values: ArrayLike<number>): number {
  if (!values.length) throw new RangeError('median requires values');
  // A typed array sorts numerically and several times faster than an array of numbers.
  const sorted = Float64Array.from(values).sort();
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function robustBaseline(values: number[]): Baseline {
  if (values.length < MINIMUM_BASELINE)
    return {
      count: values.length,
      median: values.length ? median(values) : null,
      spread: null,
      method: 'insufficient',
    };
  const center = median(values);
  const deviations = values.map((value) => Math.abs(value - center));
  const mad = median(deviations);
  if (mad > 0)
    return {
      count: values.length,
      median: center,
      spread: mad / MAD_SCALE,
      method: 'mad',
    };
  const meanDeviation =
    deviations.reduce((sum, value) => sum + value, 0) / deviations.length;
  if (meanDeviation > 0)
    return {
      count: values.length,
      median: center,
      spread: meanDeviation * MEAN_AD_SCALE,
      method: 'mean-absolute-deviation',
    };
  return {
    count: values.length,
    median: center,
    spread: 0,
    method: 'constant',
  };
}

/** A reading's signed score against the baseline, or null when the baseline cannot score. */
function scorer(baseline: Baseline) {
  const { median: center, spread } = baseline;
  if (!spread || center === null) return null;
  return (value: number) => (value - center) / spread;
}

/** Score each point against the window's robust baseline and keep those beyond the cutoff. */
export function detectAnomalies(
  points: Point[],
  cutoff = 3.5
): { baseline: Baseline; anomalies: Anomaly[] } {
  const baseline = robustBaseline(points.map((point) => point.value));
  const score = scorer(baseline);
  if (!score) return { baseline, anomalies: [] };
  const anomalies = points
    .map((point) => ({ ...point, score: score(point.value) }))
    .filter((point) => Math.abs(point.score) > cutoff)
    .map((point): Anomaly => ({
      ...point,
      direction: point.score > 0 ? 'high' : 'low',
    }));
  return { baseline, anomalies };
}

/** How many readings `detectAnomalies` would flag, without building the points. */
export function countAnomalies(values: number[], cutoff = 3.5) {
  const score = scorer(robustBaseline(values));
  if (!score) return 0;
  let count = 0;
  for (const value of values) if (Math.abs(score(value)) > cutoff) count += 1;
  return count;
}

/**
 * Ordinary least-squares line of value against time. With `projectTo`, estimate when the
 * fitted line reaches that level if it is moving towards it within `horizonHours`. This is
 * a naive linear extrapolation, not a failure prediction.
 */
export function linearTrend(
  points: Point[],
  projectTo?: number,
  horizonHours = 24 * 365
): Trend | null {
  if (points.length < 2) return null;
  const origin = Date.parse(points[0].at);
  const xs = points.map((point) => (Date.parse(point.at) - origin) / 3600000);
  const ys = points.map((point) => point.value);
  const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < xs.length; index += 1) {
    covariance += (xs[index] - meanX) * (ys[index] - meanY);
    varianceX += (xs[index] - meanX) ** 2;
    varianceY += (ys[index] - meanY) ** 2;
  }
  if (varianceX === 0) return null;
  const slopePerHour = covariance / varianceX;
  const intercept = meanY - slopePerHour * meanX;
  const rSquared =
    varianceY === 0 ? 1 : (covariance * covariance) / (varianceX * varianceY);
  let projectedCrossingAt: string | null = null;
  if (projectTo !== undefined && slopePerHour !== 0) {
    const lastX = Math.max(...xs);
    const fittedLast = intercept + slopePerHour * lastX;
    const hoursAhead = (projectTo - fittedLast) / slopePerHour;
    if (hoursAhead >= 0 && hoursAhead <= horizonHours)
      projectedCrossingAt = new Date(
        origin + (lastX + hoursAhead) * 3600000
      ).toISOString();
  }
  return { slopePerHour, intercept, rSquared, projectedCrossingAt };
}
