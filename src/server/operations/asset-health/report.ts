import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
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
import type { assetHealthFiltersSchema } from '../../contracts';
import {
  ASSET_COLUMNS,
  assetFromRow,
  getAsset,
  SUBTREE_IDS,
  type Asset,
} from '../assets';
import { endsLife, lifeEvent, serviceLives } from '../service-lives';
import {
  type AlertEvidence,
  DAY,
  type Evidence,
  gather,
  HOUR,
  iso,
  type OrderEvidence,
} from './evidence';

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
