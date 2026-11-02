import type { DatabaseSync } from 'node:sqlite';
import {
  ANOMALY_MINIMUM_READINGS,
  ANOMALY_WINDOW_DAYS,
  COMPLIANCE_WINDOW_DAYS,
  FAILURE_WINDOW_DAYS,
} from '@/lib/asset-health';
import {
  ANOMALY_SAMPLE_LIMIT,
  screenMetrics,
  type MetricScreen,
} from '../../telemetry-anomalies';
import type { Asset } from '../assets';
import type { LifeOrder } from '../service-lives';
import { WORK_ORDER_LIMIT } from '../work-orders';

export const HOUR = 3600000;
export const DAY = 86400000;

/**
 * Metrics screened per asset and window: twice what one sample may carry, so a sensor
 * alternating two sets of readings is screened whole.
 */
export const HEALTH_METRIC_LIMIT = 128;

export type AlertEvidence = {
  severity: string;
  opened: number;
  acknowledged: number | null;
  resolved: number | null;
};
export type OrderEvidence = LifeOrder & {
  status: string;
  planned: boolean;
  due: number | null;
  opened: number;
  /** The ISO week a planner scheduled the order for, such as 2026-W46. */
  week: string | null;
  /** Due times of the order's service-level clocks, and when its response came. */
  responseDue: number | null;
  responded: number | null;
  resolutionDue: number | null;
  /** When the order was completed or cancelled; null while it is open. */
  closed: number | null;
};
export type Evidence = {
  alerts: Map<string, AlertEvidence[]>;
  orders: Map<string, OrderEvidence[]>;
  screens: Map<number, Map<string, MetricScreen[]>>;
  lastReadings: Map<number, Map<string, number>>;
};

export const iso = (time: number) => new Date(time).toISOString();
const parsed = (value: unknown) =>
  value === null ? null : Date.parse(String(value));
function grouped<T>(
  rows: Record<string, unknown>[],
  map: (row: Record<string, unknown>) => T
) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = String(row.asset_id);
    const list = groups.get(key) ?? [];
    list.push(map(row));
    groups.set(key, list);
  }
  return groups;
}

/**
 * Alerts active at any of the instants: opened by the last one and not resolved before
 * the first. Bounded by the account's alert rule and resolved-alert limits.
 */
function alertEvidence(
  db: DatabaseSync,
  userId: string,
  ids: string,
  first: number,
  last: number
) {
  const rows = db
    .prepare(
      'SELECT asset_id, severity, created_at, acknowledged_at, resolved_at FROM alerts WHERE user_id = ? AND asset_id IN (SELECT value FROM json_each(?)) AND created_at <= ? AND (resolved_at IS NULL OR resolved_at > ?)'
    )
    .all(userId, ids, iso(last), iso(first));
  return grouped(rows, (row) => ({
    severity: String(row.severity),
    opened: Date.parse(String(row.created_at)),
    acknowledged: parsed(row.acknowledged_at),
    resolved: parsed(row.resolved_at),
  }));
}

/**
 * Orders that can count at any of the instants: open ones, ones closed within the
 * failure window and preventive work due within the compliance window. A cancelled
 * order's last update stands in for its cancellation, which is not recorded.
 */
function orderEvidence(
  db: DatabaseSync,
  userId: string,
  ids: string,
  first: number,
  last: number
) {
  const rows = db
    .prepare(
      `SELECT asset_id, status, maintenance_type, problem_code, due_at, created_at, started_at, completed_at, updated_at, scheduled_week, sla_response_due_at, sla_responded_at, sla_resolution_due_at FROM work_orders
       WHERE user_id = ? AND asset_id IN (SELECT value FROM json_each(?)) AND created_at <= ?
         AND (status IN ('open','in_progress') OR coalesce(completed_at, updated_at) > ? OR due_at > ?)
       ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(
      userId,
      ids,
      iso(last),
      iso(first - FAILURE_WINDOW_DAYS * DAY),
      iso(first - COMPLIANCE_WINDOW_DAYS * DAY),
      WORK_ORDER_LIMIT
    );
  return grouped(rows, (row) => {
    const status = String(row.status);
    return {
      maintenance_type: row.maintenance_type,
      problem_code: row.problem_code,
      created_at: row.created_at,
      started_at: row.started_at,
      completed_at: row.completed_at,
      status,
      planned:
        row.maintenance_type === 'preventive' ||
        row.maintenance_type === 'inspection',
      due: parsed(row.due_at),
      week: row.scheduled_week === null ? null : String(row.scheduled_week),
      responseDue: parsed(row.sla_response_due_at),
      responded: parsed(row.sla_responded_at),
      resolutionDue: parsed(row.sla_resolution_due_at),
      opened: Date.parse(String(row.created_at)),
      closed:
        status === 'open' || status === 'in_progress'
          ? null
          : Date.parse(String(row.completed_at ?? row.updated_at)),
    };
  });
}

/**
 * Each metric's numeric readings in stored samples read newest first, each parsed as it is
 * read. The series end at the first sample that would add more than HEALTH_METRIC_LIMIT
 * metrics: samples naming ever new metrics would grow them without bound, and parsing
 * never-seen names costs several times as much as names already met.
 */
function numericSeries(samples: Iterable<Record<string, unknown>>) {
  const series = new Map<string, number[]>();
  for (const sample of samples) {
    const readings = JSON.parse(String(sample.readings_json)) as Record<
      string,
      unknown
    >;
    let added = 0;
    for (const metric in readings)
      if (typeof readings[metric] === 'number' && !series.has(metric))
        added += 1;
    if (series.size + added > HEALTH_METRIC_LIMIT) break;
    for (const metric in readings) {
      const value = readings[metric];
      if (typeof value !== 'number') continue;
      const values = series.get(metric);
      if (values) values.push(value);
      else series.set(metric, [value]);
    }
  }
  return series;
}

/**
 * Screen each asset's newest samples in the anomaly window that ends at `at`, at most
 * ANOMALY_SAMPLE_LIMIT as the anomaly endpoint reads. One prepared statement runs per
 * asset as an index range that stops at the limit, so no asset's window is read whole:
 * one query ranking every asset's samples walked all of them, and concatenating them
 * held them in memory at once.
 */
function screens(
  db: DatabaseSync,
  userId: string,
  assets: Asset[],
  at: number
) {
  const newest = db.prepare(
    'SELECT readings_json FROM telemetry WHERE user_id = ? AND asset_id = ? AND recorded_at >= ? AND recorded_at <= ? ORDER BY recorded_at DESC, id DESC LIMIT ?'
  );
  const since = iso(at - ANOMALY_WINDOW_DAYS * DAY);
  const screened = new Map<string, MetricScreen[]>();
  for (const asset of assets) {
    const series = numericSeries(
      newest.iterate(userId, asset.id, since, iso(at), ANOMALY_SAMPLE_LIMIT)
    );
    if (series.size)
      screened.set(asset.id, screenMetrics(series, ANOMALY_MINIMUM_READINGS));
  }
  return screened;
}

/** Each asset's last reading recorded by `at`: one index seek per asset. */
function lastReadings(
  db: DatabaseSync,
  userId: string,
  ids: string,
  at: number
) {
  const rows = db
    .prepare(
      'SELECT j.value AS asset_id, (SELECT max(t.recorded_at) FROM telemetry t WHERE t.user_id = ? AND t.asset_id = j.value AND t.recorded_at <= ?) AS last FROM json_each(?) j'
    )
    .all(userId, iso(at), ids);
  return new Map(
    rows
      .filter((row) => row.last !== null)
      .map((row) => [String(row.asset_id), Date.parse(String(row.last))])
  );
}

/**
 * Everything the index reads for these assets at these instants, in six statements
 * whatever the number of assets; the telemetry screen runs its statement once per asset.
 */
export function gather(
  db: DatabaseSync,
  userId: string,
  assets: Asset[],
  instants: number[]
): Evidence {
  const ids = JSON.stringify(assets.map((asset) => asset.id));
  const first = Math.min(...instants);
  const last = Math.max(...instants);
  return {
    alerts: alertEvidence(db, userId, ids, first, last),
    orders: orderEvidence(db, userId, ids, first, last),
    screens: new Map(
      instants.map((at) => [at, screens(db, userId, assets, at)])
    ),
    lastReadings: new Map(
      instants.map((at) => [at, lastReadings(db, userId, ids, at)])
    ),
  };
}
