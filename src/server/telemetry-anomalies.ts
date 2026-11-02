import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  detectAnomalies,
  linearTrend,
  type Anomaly,
  type Baseline,
  type Point,
  type Trend,
} from '@/lib/anomaly';
import { telemetryAnomalySchema } from './contracts';
import { getAsset } from './operations/assets';
import { ApiError } from './errors';

export const ANOMALY_SAMPLE_LIMIT = 5000;
export const ANOMALY_RESULT_LIMIT = 500;
const MAXIMUM_RANGE_MS = 31 * 86400000;

export type TelemetryAnomalies = {
  assetId: string;
  metric: string;
  since: string;
  until: string;
  cutoff: number;
  sampleCount: number;
  truncated: boolean;
  baseline: Baseline;
  anomalyCount: number;
  anomalies: Anomaly[];
  trend: Trend | null;
};

/**
 * Score recorded readings of one metric against a robust baseline for the window, and fit
 * a linear trend. Uses the newest 5000 samples in range; `truncated` reports when older
 * samples were left out.
 */
export function analyzeTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof telemetryAnomalySchema>,
  now = Date.now()
): TelemetryAnomalies {
  getAsset(db, userId, assetId);
  const until = input.until ? Date.parse(input.until) : now;
  const since = input.since ? Date.parse(input.since) : until - 7 * 86400000;
  if (since > until || until - since > MAXIMUM_RANGE_MS || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 31 days, ending no more than five minutes in the future.'
    );
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const rows = db
    .prepare(
      "SELECT t.recorded_at AS at, j.value AS value FROM telemetry t JOIN json_each(t.readings_json) j ON j.key = ? AND j.type IN ('integer', 'real') WHERE t.user_id = ? AND t.asset_id = ? AND t.recorded_at >= ? AND t.recorded_at <= ? ORDER BY t.recorded_at DESC, t.id DESC LIMIT ?"
    )
    .all(input.metric, userId, assetId, first, last, ANOMALY_SAMPLE_LIMIT + 1);
  const truncated = rows.length > ANOMALY_SAMPLE_LIMIT;
  const points = rows
    .slice(0, ANOMALY_SAMPLE_LIMIT)
    .reverse()
    .map((row) => ({ at: String(row.at), value: Number(row.value) }));
  const { baseline, anomalies } = detectAnomalies(points, input.cutoff);
  const strongest = [...anomalies]
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
    .slice(0, ANOMALY_RESULT_LIMIT)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return {
    assetId,
    metric: input.metric,
    since: first,
    until: last,
    cutoff: input.cutoff,
    sampleCount: points.length,
    truncated,
    baseline,
    anomalyCount: anomalies.length,
    anomalies: strongest,
    trend: linearTrend(points, input.projectTo),
  };
}

export type MetricScreen = {
  metric: string;
  readings: number;
  unusual: number;
};

/**
 * Screen readings of several metrics at once, each against its own robust baseline with
 * the standard cutoff, as `analyzeTelemetry` screens one. Metrics with fewer than
 * `minimum` readings are left out. The asset health index screens recent windows this way.
 */
export function screenMetrics(
  readings: Iterable<Point & { metric: string }>,
  minimum: number
): MetricScreen[] {
  const series = new Map<string, Point[]>();
  for (const { metric, at, value } of readings) {
    const points = series.get(metric) ?? [];
    points.push({ at, value });
    series.set(metric, points);
  }
  return [...series]
    .filter(([, points]) => points.length >= minimum)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([metric, points]) => ({
      metric,
      readings: points.length,
      unusual: detectAnomalies(points).anomalies.length,
    }));
}
