import { describe, expect, it } from 'vitest';
import {
  countAnomalies,
  detectAnomalies,
  linearTrend,
  median,
  MINIMUM_BASELINE,
  robustBaseline,
  type Point,
} from './anomaly';

const hour = (index: number) =>
  new Date(Date.UTC(2026, 0, 1) + index * 3600000).toISOString();
const series = (values: number[]): Point[] =>
  values.map((value, index) => ({ at: hour(index), value }));

describe('median', () => {
  it('handles odd and even counts without mutating input', () => {
    const values = [5, 1, 3];
    expect(median(values)).toBe(3);
    expect(values).toEqual([5, 1, 3]);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow(RangeError);
  });
});

describe('robust baseline', () => {
  it('refuses to estimate spread from too few readings', () => {
    expect(robustBaseline([])).toEqual({
      count: 0,
      median: null,
      spread: null,
      method: 'insufficient',
    });
    expect(robustBaseline([1, 2, 3])).toMatchObject({
      median: 2,
      spread: null,
      method: 'insufficient',
    });
  });

  it('scales the median absolute deviation to a standard deviation estimate', () => {
    const baseline = robustBaseline([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(baseline.method).toBe('mad');
    expect(baseline.median).toBe(5);
    expect(baseline.spread).toBeCloseTo(2 / 0.6745, 6);
  });

  it('falls back to mean absolute deviation when most readings are identical', () => {
    const values = [10, 10, 10, 10, 10, 10, 10, 18];
    const baseline = robustBaseline(values);
    expect(baseline.method).toBe('mean-absolute-deviation');
    expect(baseline.spread).toBeCloseTo((8 / 8) * 1.2533141373155, 9);
    expect(robustBaseline(Array(MINIMUM_BASELINE).fill(4))).toEqual({
      count: MINIMUM_BASELINE,
      median: 4,
      spread: 0,
      method: 'constant',
    });
  });
});

describe('anomaly detection', () => {
  it('flags high and low outliers beyond the cutoff with signed scores', () => {
    const points = series([
      10, 10.2, 9.9, 10.1, 10, 9.8, 10.3, 10.1, 25, 10, 2,
    ]);
    const result = detectAnomalies(points);
    expect(
      result.anomalies.map((point) => [point.value, point.direction])
    ).toEqual([
      [25, 'high'],
      [2, 'low'],
    ]);
    expect(result.anomalies[0].score).toBeGreaterThan(3.5);
    expect(result.anomalies[1].score).toBeLessThan(-3.5);
    expect(result.anomalies[0].at).toBe(hour(8));
    expect(detectAnomalies(points, 1000).anomalies).toEqual([]);
  });

  it('reports no anomalies without a usable spread', () => {
    expect(detectAnomalies(series([1, 100])).anomalies).toEqual([]);
    expect(detectAnomalies(series(Array(10).fill(3))).baseline.method).toBe(
      'constant'
    );
    expect(detectAnomalies(series(Array(10).fill(3))).anomalies).toEqual([]);
  });

  it('counts the readings it would flag', () => {
    const values = [10, 10.2, 9.9, 10.1, 10, 9.8, 10.3, 10.1, 25, 10, 2];
    expect(countAnomalies(values)).toBe(2);
    expect(countAnomalies(values, 1000)).toBe(0);
    expect(countAnomalies([1, 100])).toBe(0);
  });
});

describe('linear trend', () => {
  it('fits slope per hour and goodness of fit', () => {
    const trend = linearTrend(series([1, 3, 5, 7]))!;
    expect(trend.slopePerHour).toBeCloseTo(2, 12);
    expect(trend.intercept).toBeCloseTo(1, 12);
    expect(trend.rSquared).toBeCloseTo(1, 12);
    expect(trend.projectedCrossingAt).toBeNull();
    const flat = linearTrend(series([4, 4, 4]))!;
    expect(flat).toMatchObject({ slopePerHour: 0, rSquared: 1 });
    expect(linearTrend(series([4, 4, 4]), 10)!.projectedCrossingAt).toBeNull();
    const noisy = linearTrend(series([1, 9, 2, 8, 3]))!;
    expect(noisy.rSquared).toBeLessThan(0.2);
  });

  it('needs at least two distinct timestamps', () => {
    expect(linearTrend(series([1]))).toBeNull();
    expect(
      linearTrend([
        { at: hour(0), value: 1 },
        { at: hour(0), value: 2 },
      ])
    ).toBeNull();
  });

  it('projects when the fitted line reaches a level it is moving towards', () => {
    const rising = series([10, 12, 14, 16]);
    expect(linearTrend(rising, 26)!.projectedCrossingAt).toBe(hour(8));
    expect(linearTrend(rising, 16)!.projectedCrossingAt).toBe(hour(3));
    expect(linearTrend(rising, 5)!.projectedCrossingAt).toBeNull();
    expect(linearTrend(rising, 26, 4)!.projectedCrossingAt).toBeNull();
    const falling = series([16, 14, 12, 10]);
    expect(linearTrend(falling, 4)!.projectedCrossingAt).toBe(hour(6));
  });
});
