import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import { reliabilityFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { getAsset } from './assets';

const HOUR = 3600000;
const MAXIMUM_RANGE_MS = 366 * 86400000;
export const RELIABILITY_ASSET_LIMIT = 50;

export type AssetReliability = {
  assetId: string;
  name: string;
  observedHours: number;
  failures: number;
  mtbfHours: number | null;
  mttrHours: number | null;
  availabilityPercent: number | null;
};
export type ReliabilityReport = {
  since: string;
  until: string;
  assetId: string | null;
  corrective: {
    failures: number;
    repairsCompleted: number;
    mttrHours: number | null;
    medianRepairHours: number | null;
    mtbfHours: number | null;
    availabilityPercent: number | null;
  };
  preventive: {
    completed: number;
    completedWithDeadline: number;
    onTime: number;
    compliancePercent: number | null;
  };
  plannedWorkPercent: number | null;
  meanResponseHours: number | null;
  backlog: {
    active: number;
    averageAgeHours: number | null;
    oldestAgeHours: number | null;
  };
  unclassifiedCompleted: number;
  assets: AssetReliability[];
};

const round = (value: number | null, digits = 2) =>
  value === null ? null : Number(value.toFixed(digits));
function middle(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[index]
    : (sorted[index - 1] + sorted[index]) / 2;
}
const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
function availability(mtbf: number | null, mttr: number | null) {
  return mtbf === null || mttr === null || mtbf + mttr === 0
    ? null
    : (mtbf / (mtbf + mttr)) * 100;
}

/**
 * Maintenance reliability indicators from recorded work orders.
 *
 * A failure is a corrective work order linked to an asset, created in the window and not
 * cancelled, so dismissed false alarms do not count. Repair time runs from startedAt to
 * completedAt of asset-linked corrective orders completed in the window.
 * MTBF divides observed asset hours by failures, assuming assets operate throughout their
 * observed hours (from the later of the window start and asset registration to the window
 * end); it is not derived from machine runtime.
 */
export function reliabilityReport(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof reliabilityFiltersSchema>,
  now = Date.now()
): ReliabilityReport {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since
    ? Date.parse(filters.since)
    : until - 90 * 86400000;
  if (
    since >= until ||
    until - since > MAXIMUM_RANGE_MS ||
    until > now + 300000
  )
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 366 days, ending no more than five minutes in the future.'
    );
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const scope = filters.assetId ? ' AND asset_id = ?' : '';
  const scoped = (...values: SQLInputValue[]): SQLInputValue[] =>
    filters.assetId
      ? [userId, filters.assetId, ...values]
      : [userId, ...values];
  const durations = (sql: string, ...values: SQLInputValue[]) =>
    db
      .prepare(sql)
      .all(...scoped(...values))
      .map((row) => Number(row.hours));

  const repairs = durations(
    'SELECT (julianday(completed_at) - julianday(started_at)) * 24 AS hours FROM work_orders WHERE user_id = ?' +
      scope +
      " AND asset_id IS NOT NULL AND maintenance_type = 'corrective' AND status = 'completed' AND started_at IS NOT NULL AND completed_at >= ? AND completed_at <= ?",
    first,
    last
  );
  const responses = durations(
    'SELECT (julianday(started_at) - julianday(created_at)) * 24 AS hours FROM work_orders WHERE user_id = ?' +
      scope +
      ' AND started_at >= ? AND started_at <= ?',
    first,
    last
  );
  const completedRow = db
    .prepare(
      "SELECT sum(maintenance_type = 'preventive') AS preventive, sum(maintenance_type = 'corrective') AS corrective, sum(maintenance_type IS NULL) AS unclassified, sum(maintenance_type = 'preventive' AND due_at IS NOT NULL) AS dated, sum(maintenance_type = 'preventive' AND due_at IS NOT NULL AND completed_at <= due_at) AS on_time FROM work_orders WHERE user_id = ?" +
        scope +
        " AND status = 'completed' AND completed_at >= ? AND completed_at <= ?"
    )
    .get(...scoped(first, last))!;
  // Backlog is the current active work, regardless of the window.
  const ages = db
    .prepare(
      'SELECT (julianday(?) - julianday(created_at)) * 24 AS hours FROM work_orders WHERE user_id = ?' +
        scope +
        " AND status IN ('open','in_progress')"
    )
    .all(new Date(now).toISOString(), ...scoped())
    .map((row) => Number(row.hours));

  // Per-asset failures and observed hours.
  const assetRows = db
    .prepare(
      "SELECT a.id, a.name, a.status, a.created_at, (SELECT count(*) FROM work_orders w WHERE w.user_id = a.user_id AND w.asset_id = a.id AND w.maintenance_type = 'corrective' AND w.status != 'cancelled' AND w.created_at >= ? AND w.created_at <= ?) AS failures FROM assets a WHERE a.user_id = ?" +
        (filters.assetId ? ' AND a.id = ?' : '') +
        ' AND a.created_at <= ?'
    )
    .all(first, last, ...scoped(last));
  const assets: AssetReliability[] = [];
  let observedHours = 0;
  let failures = 0;
  for (const row of assetRows) {
    const count = Number(row.failures);
    // Retired assets without failures in the window carry no reliability evidence.
    if (row.status === 'retired' && count === 0) continue;
    const start = Math.max(since, Date.parse(String(row.created_at)));
    const hours = Math.max(0, (until - start) / HOUR);
    observedHours += hours;
    failures += count;
    if (!count) continue;
    const assetRepairs = db
      .prepare(
        "SELECT (julianday(completed_at) - julianday(started_at)) * 24 AS hours FROM work_orders WHERE user_id = ? AND asset_id = ? AND maintenance_type = 'corrective' AND status = 'completed' AND started_at IS NOT NULL AND completed_at >= ? AND completed_at <= ?"
      )
      .all(userId, String(row.id), first, last)
      .map((value) => Number(value.hours));
    const mtbf = hours / count;
    const mttr = mean(assetRepairs);
    assets.push({
      assetId: String(row.id),
      name: String(row.name),
      observedHours: round(hours)!,
      failures: count,
      mtbfHours: round(mtbf),
      mttrHours: round(mttr),
      availabilityPercent: round(availability(mtbf, mttr)),
    });
  }
  assets.sort(
    (a, b) =>
      b.failures - a.failures ||
      (b.mttrHours ?? 0) - (a.mttrHours ?? 0) ||
      a.name.localeCompare(b.name)
  );
  const mttr = mean(repairs);
  const mtbf = failures ? observedHours / failures : null;
  const preventiveCompleted = Number(completedRow.preventive ?? 0);
  const correctiveCompleted = Number(completedRow.corrective ?? 0);
  const dated = Number(completedRow.dated ?? 0);
  const onTime = Number(completedRow.on_time ?? 0);
  return {
    since: first,
    until: last,
    assetId: filters.assetId ?? null,
    corrective: {
      failures,
      repairsCompleted: repairs.length,
      mttrHours: round(mttr),
      medianRepairHours: round(middle(repairs)),
      mtbfHours: round(mtbf),
      availabilityPercent: round(availability(mtbf, mttr)),
    },
    preventive: {
      completed: preventiveCompleted,
      completedWithDeadline: dated,
      onTime,
      compliancePercent: dated ? round((onTime / dated) * 100) : null,
    },
    plannedWorkPercent:
      preventiveCompleted + correctiveCompleted
        ? round(
            (preventiveCompleted /
              (preventiveCompleted + correctiveCompleted)) *
              100
          )
        : null,
    meanResponseHours: round(mean(responses)),
    backlog: {
      active: ages.length,
      averageAgeHours: round(mean(ages)),
      oldestAgeHours: ages.length ? round(Math.max(...ages)) : null,
    },
    unclassifiedCompleted: Number(completedRow.unclassified ?? 0),
    assets: assets.slice(0, RELIABILITY_ASSET_LIMIT),
  };
}
