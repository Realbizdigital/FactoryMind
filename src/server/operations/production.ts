import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  combineRuns,
  downtimePareto,
  runIssue,
  type DowntimeReason,
  type OeeFigures,
  type ParetoItem,
} from '@/lib/oee';
import {
  oeeFiltersSchema,
  productionRunFiltersSchema,
  productionRunPatchSchema,
  type ProductionRunInput,
} from '../contracts';
import { ApiError, notFound } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';

export const PRODUCTION_RUN_LIMIT = 20000;
export const OEE_ASSET_LIMIT = 50;
const DAY = 86400000;

export type ProductionRun = {
  id: string;
  assetId: string;
  startedAt: string;
  endedAt: string;
  plannedMinutes: number;
  downtimeMinutes: number;
  downtimeReasons: DowntimeReason[];
  idealCycleSeconds: number;
  totalCount: number;
  goodCount: number;
  notes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  oee: OeeFigures;
};
export type OeeReport = {
  since: string;
  until: string;
  assetId: string | null;
  runCount: number;
  overall: OeeFigures;
  downtime: ParetoItem[];
  assets: (OeeFigures & { assetId: string; name: string; runCount: number })[];
  daily: (OeeFigures & { date: string; runCount: number })[];
};

function run(row: Record<string, unknown>): ProductionRun {
  const figures = {
    plannedMinutes: Number(row.planned_minutes),
    downtimeMinutes: Number(row.downtime_minutes),
    idealCycleSeconds: Number(row.ideal_cycle_seconds),
    totalCount: Number(row.total_count),
    goodCount: Number(row.good_count),
  };
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    startedAt: String(row.started_at),
    endedAt: String(row.ended_at),
    ...figures,
    downtimeReasons: JSON.parse(String(row.downtime_json)),
    notes: String(row.notes),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    oee: combineRuns([figures]),
  };
}
const iso = (value: string) => new Date(value).toISOString();

function checkRun(
  db: DatabaseSync,
  userId: string,
  value: Omit<
    ProductionRun,
    'id' | 'version' | 'createdAt' | 'updatedAt' | 'oee'
  >,
  now: number
) {
  if (getAsset(db, userId, value.assetId).status === 'retired')
    throw new ApiError(
      409,
      'ASSET_RETIRED',
      'Retired assets cannot receive production runs.'
    );
  const issue = runIssue(value, now);
  if (issue) throw new ApiError(400, 'INCONSISTENT_RUN', issue);
}

export function getProductionRun(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM production_runs WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return run(row);
}

export function listProductionRuns(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof productionRunFiltersSchema>
) {
  const where = ['user_id = ?'];
  const args: SQLInputValue[] = [userId];
  if (filters.assetId) {
    where.push('asset_id = ?');
    args.push(filters.assetId);
  }
  if (filters.since) {
    where.push('started_at >= ?');
    args.push(iso(filters.since));
  }
  if (filters.until) {
    where.push('started_at <= ?');
    args.push(iso(filters.until));
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        'SELECT * FROM production_runs WHERE ' +
          clause +
          ' ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map(run),
    total: Number(
      db
        .prepare(
          'SELECT count(*) AS total FROM production_runs WHERE ' + clause
        )
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}

export function createProductionRun(
  db: DatabaseSync,
  userId: string,
  input: ProductionRunInput,
  now = Date.now()
) {
  return transaction(db, () => {
    const value = {
      ...input,
      startedAt: iso(input.startedAt),
      endedAt: iso(input.endedAt),
    };
    checkRun(db, userId, value, now);
    if (
      Number(
        db
          .prepare(
            'SELECT count(*) AS total FROM production_runs WHERE user_id = ?'
          )
          .get(userId)!.total
      ) >= PRODUCTION_RUN_LIMIT
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        `The account production run limit of ${PRODUCTION_RUN_LIMIT} was reached.`
      );
    const id = randomUUID();
    const stamp = new Date(now).toISOString();
    db.prepare(
      'INSERT INTO production_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(
      id,
      userId,
      value.assetId,
      value.startedAt,
      value.endedAt,
      value.plannedMinutes,
      value.downtimeMinutes,
      value.idealCycleSeconds,
      value.totalCount,
      value.goodCount,
      JSON.stringify(value.downtimeReasons),
      value.notes,
      stamp,
      stamp
    );
    audit(db, userId, 'production_run.created', id, {}, now);
    return getProductionRun(db, userId, id);
  });
}

export function patchProductionRun(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof productionRunPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getProductionRun(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This production run changed. Reload before editing.'
      );
    const value = {
      assetId: input.assetId ?? old.assetId,
      startedAt: input.startedAt ? iso(input.startedAt) : old.startedAt,
      endedAt: input.endedAt ? iso(input.endedAt) : old.endedAt,
      plannedMinutes: input.plannedMinutes ?? old.plannedMinutes,
      downtimeMinutes: input.downtimeMinutes ?? old.downtimeMinutes,
      downtimeReasons: input.downtimeReasons ?? old.downtimeReasons,
      idealCycleSeconds: input.idealCycleSeconds ?? old.idealCycleSeconds,
      totalCount: input.totalCount ?? old.totalCount,
      goodCount: input.goodCount ?? old.goodCount,
      notes: input.notes ?? old.notes,
    };
    checkRun(db, userId, value, now);
    db.prepare(
      'UPDATE production_runs SET asset_id = ?, started_at = ?, ended_at = ?, planned_minutes = ?, downtime_minutes = ?, ideal_cycle_seconds = ?, total_count = ?, good_count = ?, downtime_json = ?, notes = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?'
    ).run(
      value.assetId,
      value.startedAt,
      value.endedAt,
      value.plannedMinutes,
      value.downtimeMinutes,
      value.idealCycleSeconds,
      value.totalCount,
      value.goodCount,
      JSON.stringify(value.downtimeReasons),
      value.notes,
      new Date(now).toISOString(),
      id,
      userId
    );
    audit(
      db,
      userId,
      'production_run.updated',
      id,
      { version: old.version + 1 },
      now
    );
    return getProductionRun(db, userId, id);
  });
}

export function deleteProductionRun(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number,
  now = Date.now()
) {
  transaction(db, () => {
    const old = getProductionRun(db, userId, id);
    if (old.version !== version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This production run changed. Reload before deleting.'
      );
    db.prepare('DELETE FROM production_runs WHERE id = ? AND user_id = ?').run(
      id,
      userId
    );
    audit(db, userId, 'production_run.deleted', id, {}, now);
  });
}

/**
 * Measured OEE for runs that started in the window (default the 30 days before now, at
 * most 366 days), overall, per asset (worst first) and per UTC start day, with a
 * downtime Pareto.
 */
export function oeeReport(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof oeeFiltersSchema>,
  now = Date.now()
): OeeReport {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since ? Date.parse(filters.since) : until - 30 * DAY;
  if (since >= until || until - since > 366 * DAY || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 366 days, ending no more than five minutes in the future.'
    );
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const runs = db
    .prepare(
      'SELECT r.*, a.name AS asset_name FROM production_runs r JOIN assets a ON a.id = r.asset_id AND a.user_id = r.user_id WHERE r.user_id = ?' +
        (filters.assetId ? ' AND r.asset_id = ?' : '') +
        ' AND r.started_at >= ? AND r.started_at <= ? ORDER BY r.started_at, r.id'
    )
    .all(
      ...(filters.assetId
        ? [userId, filters.assetId, first, last]
        : [userId, first, last])
    )
    .map((row) => ({ ...run(row), assetName: String(row.asset_name) }));
  const group = <K extends string>(key: (item: (typeof runs)[number]) => K) => {
    const groups = new Map<K, typeof runs>();
    for (const item of runs)
      groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
    return groups;
  };
  const assets = [...group((item) => item.assetId)]
    .map(([assetId, items]) => ({
      assetId,
      name: items[0].assetName,
      runCount: items.length,
      ...combineRuns(items),
    }))
    .sort(
      (a, b) =>
        (a.oeePercent ?? 0) - (b.oeePercent ?? 0) ||
        a.name.localeCompare(b.name)
    )
    .slice(0, OEE_ASSET_LIMIT);
  const daily = [...group((item) => item.startedAt.slice(0, 10))].map(
    ([date, items]) => ({
      date,
      runCount: items.length,
      ...combineRuns(items),
    })
  );
  return {
    since: first,
    until: last,
    assetId: filters.assetId ?? null,
    runCount: runs.length,
    overall: combineRuns(runs),
    downtime: downtimePareto(runs),
    assets,
    daily,
  };
}
