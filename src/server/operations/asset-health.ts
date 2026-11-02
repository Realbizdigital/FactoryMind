import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  ANOMALY_MINIMUM_READINGS,
  ANOMALY_WINDOW_DAYS,
  COMPLIANCE_WINDOW_DAYS,
  FAILURE_WINDOW_DAYS,
  HEALTH_BANDS,
  healthIndex,
  healthTrend,
  mainDriver,
  TREND_DAYS,
  type HealthBand,
  type HealthComponentKey,
  type HealthFacts,
  type HealthIndex,
  type HealthTrend,
} from '@/lib/asset-health';
import { isoWeekOf } from '@/lib/iso-week';
import type { assetHealthFiltersSchema } from '../contracts';
import {
  ANOMALY_SAMPLE_LIMIT,
  screenMetrics,
  type MetricScreen,
} from '../telemetry-anomalies';
import {
  ASSET_COLUMNS,
  assetFromRow,
  getAsset,
  SUBTREE_IDS,
  type Asset,
} from './assets';
import {
  endsLife,
  lifeEvent,
  serviceLives,
  type LifeOrder,
} from './service-lives';
import { WORK_ORDER_LIMIT } from './work-orders';

const HOUR = 3600000;
const DAY = 86400000;

/**
 * Metrics screened per asset and window: twice what one sample may carry, so a sensor
 * alternating two sets of readings is screened whole.
 */
export const HEALTH_METRIC_LIMIT = 128;
/**
 * Health reads, of one asset or the ranking, per minute for each caller (an API token, or
 * a signed-in person in any workspace): the ranking reads up to every asset's recent
 * telemetry. Nothing is stored, so callers never share a budget.
 */
export const ASSET_HEALTH_RATE = { maximum: 20, windowMs: 60000 };

export type AssetHealth = HealthIndex & {
  asset: Asset;
  asOf: string;
  /** The instant the trend compares with, TREND_DAYS before `asOf`. */
  comparedWith: string;
  /** Null for an asset registered after `comparedWith`. */
  trend: HealthTrend | null;
};
export type FleetHealthItem = Pick<AssetHealth, 'asset' | 'score' | 'band'> & {
  trend: HealthTrend | null;
  mainDriver: { key: HealthComponentKey; driver: string } | null;
};
export type FleetRanking = {
  asOf: string;
  comparedWith: string;
  bands: Record<HealthBand, number>;
  /** Worst first: lowest score, then name. */
  items: FleetHealthItem[];
};
export type FleetHealth = FleetRanking & {
  total: number;
  limit: number;
  offset: number;
};

type AlertEvidence = {
  severity: string;
  opened: number;
  acknowledged: number | null;
  resolved: number | null;
};
type OrderEvidence = LifeOrder & {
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
type Evidence = {
  alerts: Map<string, AlertEvidence[]>;
  orders: Map<string, OrderEvidence[]>;
  screens: Map<number, Map<string, MetricScreen[]>>;
  lastReadings: Map<number, Map<string, number>>;
};

const iso = (time: number) => new Date(time).toISOString();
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
function gather(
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

/**
 * Whether an order open at `at` is past a service-level target by then: its response
 * was due and had not come in time, or its resolution was due. The stored due times are
 * replayed rather than the recorded breaches, which are only written when a clock is
 * next looked at.
 */
function breachedBy(order: OrderEvidence, at: number) {
  const late = (due: number | null) => due !== null && due < at;
  return (
    (late(order.responseDue) &&
      (order.responded === null || order.responded > order.responseDue!)) ||
    late(order.resolutionDue)
  );
}

function factsAt(asset: Asset, at: number, evidence: Evidence): HealthFacts {
  const alerts = (evidence.alerts.get(asset.id) ?? []).filter(
    (alert) =>
      alert.opened <= at && (alert.resolved === null || alert.resolved > at)
  );
  const critical = alerts.filter((alert) => alert.severity === 'critical');
  const warning = alerts.filter((alert) => alert.severity === 'warning');
  const acknowledged = (list: AlertEvidence[]) =>
    list.filter(
      (alert) => alert.acknowledged !== null && alert.acknowledged <= at
    ).length;
  const orders = (evidence.orders.get(asset.id) ?? []).filter(
    (order) => order.opened <= at
  );
  const open = orders.filter(
    (order) => order.closed === null || order.closed > at
  );
  const due = orders.filter(
    (order) =>
      order.planned &&
      order.status !== 'cancelled' &&
      order.due !== null &&
      order.due > at - COMPLIANCE_WINDOW_DAYS * DAY &&
      order.due <= at
  );
  const overdue = open
    .filter((order) => order.planned && order.due !== null && order.due < at)
    .map((order) => (at - order.due!) / DAY);
  const week = isoWeekOf(at);
  const failureStart = at - FAILURE_WINDOW_DAYS * DAY;
  const events = orders
    .filter(
      (order) =>
        order.status === 'completed' &&
        order.completed_at !== null &&
        order.closed! > failureStart &&
        order.closed! <= at &&
        endsLife(order)
    )
    .map((order) => lifeEvent(order));
  const failures = events.filter((event) => event.failed);
  const lives = serviceLives(
    [
      {
        id: asset.id,
        status: asset.status,
        createdAt: Date.parse(asset.createdAt),
      },
    ],
    new Map([[asset.id, events]]),
    failureStart,
    at
  );
  const lastReading = evidence.lastReadings.get(at)!.get(asset.id);
  return {
    alerts: {
      critical: critical.length,
      warning: warning.length,
      acknowledgedCritical: acknowledged(critical),
      acknowledgedWarning: acknowledged(warning),
    },
    anomalies: evidence.screens.get(at)!.get(asset.id) ?? [],
    failures: {
      failures: failures.length,
      exposureHours: lives.reduce(
        (sum, life) => sum + Math.max(0, life.end - life.start) / HOUR,
        0
      ),
      daysSinceLastFailure: failures.length
        ? (at - Math.max(...failures.map((event) => event.stop))) / DAY
        : null,
    },
    preventive: {
      due: due.length,
      onTime: due.filter(
        (order) =>
          order.status === 'completed' &&
          order.closed !== null &&
          order.closed <= order.due!
      ).length,
      overdue: overdue.length,
      mostOverdueDays: overdue.length ? Math.max(...overdue) : 0,
    },
    backlog: {
      ages: open.map((order) => (at - order.opened) / DAY),
      breached: open.filter((order) => breachedBy(order, at)).length,
      missedWeek: open.filter(
        (order) => order.week !== null && order.week < week
      ).length,
    },
    freshness: {
      monitored: asset.status === 'active',
      hoursSinceLastReading:
        lastReading === undefined ? null : (at - lastReading) / HOUR,
    },
  };
}

/** The index of each asset now and TREND_DAYS earlier, from one batch of queries. */
function evaluate(
  db: DatabaseSync,
  userId: string,
  assets: Asset[],
  now: number
) {
  const before = now - TREND_DAYS * DAY;
  const evidence = gather(db, userId, assets, [now, before]);
  return {
    asOf: iso(now),
    comparedWith: iso(before),
    results: assets.map((asset) => {
      const index = healthIndex(factsAt(asset, now, evidence));
      const existed = Date.parse(asset.createdAt) <= before;
      return {
        asset,
        index,
        trend: existed
          ? healthTrend(
              index.score,
              healthIndex(factsAt(asset, before, evidence)).score
            )
          : null,
      };
    }),
  };
}

/** The health index of one asset, with every component and the trend over 30 days. */
export function assetHealth(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  now = Date.now()
): AssetHealth {
  const asset = getAsset(db, userId, assetId);
  const { asOf, comparedWith, results } = evaluate(db, userId, [asset], now);
  const [{ index, trend }] = results;
  return { asset, asOf, comparedWith, ...index, trend };
}

/**
 * Rank assets worst first. Every query is batched over the whole set, so the cost grows
 * with the records read, never with one query per asset.
 */
export function rankAssets(
  db: DatabaseSync,
  userId: string,
  assets: Asset[],
  now = Date.now()
): FleetRanking {
  const { asOf, comparedWith, results } = evaluate(db, userId, assets, now);
  const bands = Object.fromEntries(
    HEALTH_BANDS.map((entry) => [entry.band, 0])
  ) as Record<HealthBand, number>;
  for (const result of results) bands[result.index.band] += 1;
  const items = results
    .map((result): FleetHealthItem => ({
      asset: result.asset,
      score: result.index.score,
      band: result.index.band,
      trend: result.trend,
      mainDriver: mainDriver(result.index),
    }))
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.asset.name.localeCompare(b.asset.name, 'en') ||
        (a.asset.id < b.asset.id ? -1 : 1)
    );
  return { asOf, comparedWith, bands, items };
}

/**
 * Assets a ranking covers: every asset in service (not retired), optionally of one
 * equipment type and below one asset. A missing or foreign parent is 404.
 */
export function rankedAssets(
  db: DatabaseSync,
  userId: string,
  filters: { equipmentType?: string; parentId?: string } = {}
) {
  const where = ["a.user_id = ? AND a.status != 'retired'"];
  const args: string[] = [userId];
  if (filters.equipmentType) {
    where.push('a.equipment_type = ?');
    args.push(filters.equipmentType);
  }
  if (filters.parentId) {
    getAsset(db, userId, filters.parentId);
    where.push(`a.id IN (${SUBTREE_IDS}) AND a.id != ?`);
    args.push(filters.parentId, userId, userId, filters.parentId);
  }
  return db
    .prepare(
      `SELECT ${ASSET_COLUMNS} FROM assets a WHERE ${where.join(' AND ')}`
    )
    .all(...args)
    .map(assetFromRow);
}

/** The fleet ranking, worst first, one page at a time. */
export function fleetHealth(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof assetHealthFiltersSchema>,
  now = Date.now()
): FleetHealth {
  const ranking = rankAssets(
    db,
    userId,
    rankedAssets(db, userId, filters),
    now
  );
  return {
    ...ranking,
    items: ranking.items.slice(filters.offset, filters.offset + filters.limit),
    total: ranking.items.length,
    limit: filters.limit,
    offset: filters.offset,
  };
}
