import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { telemetrySummarySchema } from './contracts';
import { getAsset } from './operations';
import { ApiError } from './errors';
export type TelemetrySummary = {
  assetId: string;
  metric: string;
  bucket: 'hour' | 'day';
  since: string;
  until: string;
  totals: {
    count: number;
    min: number | null;
    max: number | null;
    average: number | null;
  };
  buckets: {
    start: string;
    count: number;
    min: number;
    max: number;
    average: number;
  }[];
};
export function summarizeTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof telemetrySummarySchema>,
  now = Date.now()
): TelemetrySummary {
  getAsset(db, userId, assetId);
  const until = input.until ? Date.parse(input.until) : now;
  const since = input.since ? Date.parse(input.since) : until - 86400000;
  const maxRange = (input.bucket === 'hour' ? 31 : 366) * 86400000;
  if (since > until || until - since > maxRange || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range up to 31 days for hourly buckets or 366 days for daily buckets, ending no more than five minutes in the future.'
    );
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const bucket =
    input.bucket === 'hour'
      ? "substr(t.recorded_at, 1, 13) || ':00:00.000Z'"
      : "substr(t.recorded_at, 1, 10) || 'T00:00:00.000Z'";
  const rows = db
    .prepare(
      `SELECT ${bucket} AS start, count(*) AS count, min(j.value) AS minimum, max(j.value) AS maximum, avg(j.value) AS average FROM telemetry t JOIN json_each(t.readings_json) j ON j.key = ? WHERE t.user_id = ? AND t.asset_id = ? AND t.recorded_at >= ? AND t.recorded_at <= ? GROUP BY start ORDER BY start`
    )
    .all(input.metric, userId, assetId, first, last);
  const buckets = rows.map((row) => ({
    start: String(row.start),
    count: Number(row.count),
    min: Number(row.minimum),
    max: Number(row.maximum),
    average: Number(row.average),
  }));
  const count = buckets.reduce((sum, value) => sum + value.count, 0);
  return {
    assetId,
    metric: input.metric,
    bucket: input.bucket,
    since: first,
    until: last,
    totals: {
      count,
      min: count ? Math.min(...buckets.map((value) => value.min)) : null,
      max: count ? Math.max(...buckets.map((value) => value.max)) : null,
      average: count
        ? buckets.reduce((sum, value) => sum + value.average * value.count, 0) /
          count
        : null,
    },
    buckets,
  };
}
