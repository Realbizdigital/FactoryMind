import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ApiError } from '../errors';
import { getAsset } from './assets';

const DAY = 86400000;
/** Completed orders one analysis reads at most; older ones are left out and flagged. */
export const LIFE_ORDER_LIMIT = 20000;
/** Analysis windows span at most ten years. */
export const LONGEST_WINDOW_DAYS = 3653;

/** One asset, every asset of one equipment type, or with neither every asset. */
export type ServiceScope = { assetId?: string; equipmentType?: string };
export type ServiceAsset = { id: string; status: string; createdAt: number };
/**
 * A stretch of service of one asset, in epoch milliseconds, from a renewal to a failure,
 * a preventive replacement or the end of the window. An order reported while earlier
 * work on the asset was unfinished, or before the window, ends a stretch of no length.
 */
export type ServiceLife = {
  assetId: string;
  start: number;
  end: number;
  failed: boolean;
};
export type ServiceHistory = {
  assets: ServiceAsset[];
  lives: ServiceLife[];
  ordersRead: number;
  truncated: boolean;
  /** Where lives are traced from: the window start, or the oldest order read when truncated. */
  start: number;
};
export type LifeEvent = { stop: number; restart: number; failed: boolean };
/**
 * A completed work order's row, of which `maintenance_type`, `problem_code`,
 * `created_at`, `started_at` and `completed_at` place it in an asset's life.
 */
export type LifeOrder = Record<string, unknown>;

/**
 * The analysis window in epoch milliseconds: `until` defaults to now and `since` to
 * `defaultDays` before it. Ranges must be ordered, at most ten years long and end no
 * more than five minutes ahead.
 */
export function analysisWindow(
  filters: { since?: string; until?: string },
  now: number,
  defaultDays: number
) {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since
    ? Date.parse(filters.since)
    : until - defaultDays * DAY;
  if (
    since >= until ||
    until - since > LONGEST_WINDOW_DAYS * DAY ||
    until > now + 300000
  )
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to ten years, ending no more than five minutes in the future.'
    );
  return { since, until };
}

/** The assets condition of a scope; the column names are fixed, never user input. */
function assetCondition(scope: ServiceScope): {
  sql: string;
  values: SQLInputValue[];
} {
  if (scope.assetId) return { sql: ' AND id = ?', values: [scope.assetId] };
  if (scope.equipmentType)
    return { sql: ' AND equipment_type = ?', values: [scope.equipmentType] };
  return { sql: '', values: [] };
}

/** Assets in scope that were registered by the end of the window. */
function scopeAssets(
  db: DatabaseSync,
  userId: string,
  scope: ServiceScope,
  last: string
): ServiceAsset[] {
  const condition = assetCondition(scope);
  return db
    .prepare(
      `SELECT id, status, created_at FROM assets WHERE user_id = ?${condition.sql} AND created_at <= ?`
    )
    .all(userId, ...condition.values, last)
    .map((row) => ({
      id: String(row.id),
      status: String(row.status),
      createdAt: Date.parse(String(row.created_at)),
    }));
}

/**
 * Whether a completed order ends a life: a failure in the Pareto sense (corrective, or
 * carrying a problem code) or a preventive replacement. Inspections and unclassified
 * orders without a problem code renew nothing.
 */
export function endsLife(order: LifeOrder) {
  return (
    order.maintenance_type === 'corrective' ||
    order.maintenance_type === 'preventive' ||
    order.problem_code !== null
  );
}

/**
 * The life a completed order ends. Unplanned work stops the item when it is reported,
 * planned work when it starts, and the item restarts when the order completes. With a
 * problem code, only failures with that code count as failures.
 */
export function lifeEvent(order: LifeOrder, problemCode?: string): LifeEvent {
  const failureLike =
    order.maintenance_type === 'corrective' || order.problem_code !== null;
  const planned =
    order.maintenance_type === 'preventive' ||
    order.maintenance_type === 'inspection';
  return {
    stop: Date.parse(
      String(
        planned ? (order.started_at ?? order.completed_at) : order.created_at
      )
    ),
    restart: Date.parse(String(order.completed_at)),
    failed: failureLike && (!problemCode || order.problem_code === problemCode),
  };
}

/** Completed orders that end a life on the scoped assets (see `endsLife`), newest first. */
function lifeEvents(
  db: DatabaseSync,
  userId: string,
  scope: ServiceScope,
  problemCode: string | undefined,
  first: string,
  last: string
) {
  const condition = assetCondition(scope);
  const rows = db
    .prepare(
      `SELECT id, asset_id, maintenance_type, problem_code, created_at, started_at, completed_at FROM work_orders
       WHERE user_id = ? AND status = 'completed' AND completed_at >= ? AND completed_at <= ?
         AND (maintenance_type IN ('corrective','preventive') OR problem_code IS NOT NULL)
         AND asset_id IN (SELECT id FROM assets WHERE user_id = ?${condition.sql} AND created_at <= ?)
       ORDER BY completed_at DESC, id DESC LIMIT ?`
    )
    .all(
      userId,
      first,
      last,
      userId,
      ...condition.values,
      last,
      LIFE_ORDER_LIMIT + 1
    );
  const truncated = rows.length > LIFE_ORDER_LIMIT;
  const read = rows.slice(0, LIFE_ORDER_LIMIT);
  const events = new Map<string, LifeEvent[]>();
  for (const row of read) {
    const assetId = String(row.asset_id);
    const list = events.get(assetId) ?? [];
    list.push(lifeEvent(row, problemCode));
    events.set(assetId, list);
  }
  return {
    events,
    ordersRead: read.length,
    truncated,
    // Without the older orders, lives can only be traced from the oldest order read.
    start: truncated
      ? Date.parse(String(read.at(-1)!.completed_at))
      : Date.parse(first),
  };
}

/**
 * The lives of these assets from `start` to `until`, given the events that end them.
 * Like MTBF, they assume an asset runs throughout its time in service; they are not
 * measured runtime. Each asset starts at the later of `start` and its registration,
 * every event renews it as good as new when its order completes, and the time from the
 * last renewal to `until` is a last life, not ending in failure, unless the asset was
 * retired, since its retirement date is not recorded.
 */
export function serviceLives(
  assets: ServiceAsset[],
  events: Map<string, LifeEvent[]>,
  start: number,
  until: number
): ServiceLife[] {
  const lives: ServiceLife[] = [];
  for (const asset of assets) {
    let renewed = Math.max(start, asset.createdAt);
    const ordered = (events.get(asset.id) ?? []).sort(
      (a, b) => a.stop - b.stop || a.restart - b.restart
    );
    for (const event of ordered) {
      lives.push({
        assetId: asset.id,
        start: renewed,
        end: event.stop,
        failed: event.failed,
      });
      renewed = Math.max(renewed, event.restart);
    }
    if (asset.status !== 'retired' && until > renewed)
      lives.push({
        assetId: asset.id,
        start: renewed,
        end: until,
        failed: false,
      });
  }
  return lives;
}

/**
 * The service history of the assets in scope over a window, traced from completed work
 * orders as `serviceLives` describes. With a problem code, only failures with that code
 * count as failures. A missing or foreign asset is 404 rather than an empty history.
 * Shared by the Weibull and reliability growth analyses, and the asset health index
 * traces lives with the same functions, so that all of them count the same failures.
 */
export function traceServiceLives(
  db: DatabaseSync,
  userId: string,
  scope: ServiceScope,
  problemCode: string | undefined,
  window: { since: number; until: number }
): ServiceHistory {
  if (scope.assetId) getAsset(db, userId, scope.assetId);
  const first = new Date(window.since).toISOString();
  const last = new Date(window.until).toISOString();
  const assets = scopeAssets(db, userId, scope, last);
  const extracted = lifeEvents(db, userId, scope, problemCode, first, last);
  return {
    assets,
    lives: serviceLives(
      assets,
      extracted.events,
      extracted.start,
      window.until
    ),
    ordersRead: extracted.ordersRead,
    truncated: extracted.truncated,
    start: extracted.start,
  };
}
