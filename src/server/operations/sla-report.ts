import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import type { slaReportFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { getAsset } from './assets';
import {
  SLA_PRIORITIES,
  slaFromRow,
  type SlaClock,
  type SlaPriority,
} from './sla';

const HOUR = 3600000;
const DAY = 24 * HOUR;
export const SLA_REPORT_ASSET_LIMIT = 50;

export type SlaStats = {
  /** Clocks that stopped by their due time. */
  met: number;
  breached: number;
  /** Clocks still running inside their target. */
  running: number;
  /** met / (met + breached), as a percentage. */
  compliancePercent: number | null;
  /** Hours from opening to the milestone, over the clocks that stopped. */
  medianHours: number | null;
  p90Hours: number | null;
};
export type SlaGroup = {
  /** Orders with at least one clock counted here. */
  orders: number;
  response: SlaStats;
  resolution: SlaStats;
};
export type SlaReport = {
  since: string;
  until: string;
  assetId: string | null;
  overall: SlaGroup;
  byPriority: (SlaGroup & { priority: SlaPriority })[];
  byAsset: (SlaGroup & { assetId: string | null; name: string })[];
  byMonth: (SlaGroup & { month: string })[];
};

type Tally = {
  orders: number;
  response: { met: number; breached: number; running: number; hours: number[] };
  resolution: {
    met: number;
    breached: number;
    running: number;
    hours: number[];
  };
};
const tally = (): Tally => ({
  orders: 0,
  response: { met: 0, breached: 0, running: 0, hours: [] },
  resolution: { met: 0, breached: 0, running: 0, hours: [] },
});

/** Linear interpolation between the closest ranks, so the 50th percentile is the median. */
function percentile(sorted: number[], share: number) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * share;
  const lower = Math.floor(position);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
const round = (value: number | null, digits: number) =>
  value === null ? null : Number(value.toFixed(digits));

function stats(clocks: Tally['response']): SlaStats {
  const hours = [...clocks.hours].sort((a, b) => a - b);
  const decided = clocks.met + clocks.breached;
  return {
    met: clocks.met,
    breached: clocks.breached,
    running: clocks.running,
    compliancePercent: decided ? round((clocks.met / decided) * 100, 1) : null,
    medianHours: round(percentile(hours, 0.5), 2),
    p90Hours: round(percentile(hours, 0.9), 2),
  };
}
const group = (value: Tally): SlaGroup => ({
  orders: value.orders,
  response: stats(value.response),
  resolution: stats(value.resolution),
});

/** Add one order's clocks; returns false when none of them counts. */
function add(
  into: Tally,
  openedAt: number,
  clocks: { response: SlaClock | null; resolution: SlaClock | null }
) {
  let counted = false;
  for (const kind of ['response', 'resolution'] as const) {
    const clock = clocks[kind];
    if (!clock || clock.state === 'cancelled') continue;
    counted = true;
    const target = into[kind];
    if (clock.state === 'met') target.met += 1;
    else if (clock.state === 'breached') target.breached += 1;
    else target.running += 1;
    if (clock.stoppedAt !== null)
      target.hours.push((Date.parse(clock.stoppedAt) - openedAt) / HOUR);
  }
  if (counted) into.orders += 1;
  return counted;
}

/** Every UTC month from the one holding `since` to the one holding `until`. */
function months(since: number, until: number) {
  const result: string[] = [];
  const cursor = new Date(since);
  cursor.setUTCDate(1);
  cursor.setUTCHours(0, 0, 0, 0);
  while (cursor.getTime() <= until) {
    result.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return result;
}

/**
 * Service-level compliance of the work orders opened in a window (default the 90 days
 * before now, at most 366 days) that carry a target: overall, by priority, by asset (the
 * 50 with the most breaches) and by the UTC month they were opened in. Each clock counts as
 * met, breached or running as the order reports it now; clocks of orders cancelled before
 * the target was met or breached are left out. Times run from opening to the first start
 * or completion. The 5,000-order account limit bounds what is read.
 */
export function slaReport(
  db: DatabaseSync,
  userId: string,
  filters: z.infer<typeof slaReportFiltersSchema>,
  now = Date.now()
): SlaReport {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since ? Date.parse(filters.since) : until - 90 * DAY;
  if (since >= until || until - since > 366 * DAY || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to 366 days, ending no more than five minutes in the future.'
    );
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const args: SQLInputValue[] = [userId, first, last];
  if (filters.assetId) args.push(filters.assetId);
  const rows = db
    .prepare(
      'SELECT * FROM work_orders WHERE user_id = ? AND created_at >= ? AND created_at <= ? AND (sla_response_due_at IS NOT NULL OR sla_resolution_due_at IS NOT NULL)' +
        (filters.assetId ? ' AND asset_id = ?' : '')
    )
    .all(...args);
  const overall = tally();
  const priorities = new Map(SLA_PRIORITIES.map((key) => [key, tally()]));
  const assets = new Map<string | null, Tally>();
  const monthly = new Map(months(since, until).map((key) => [key, tally()]));
  for (const row of rows) {
    const openedAt = Date.parse(String(row.created_at));
    const clocks = slaFromRow(row, now);
    if (!add(overall, openedAt, clocks)) continue;
    const asset = row.asset_id === null ? null : String(row.asset_id);
    if (!assets.has(asset)) assets.set(asset, tally());
    for (const into of [
      priorities.get(String(row.priority) as SlaPriority),
      assets.get(asset),
      monthly.get(String(row.created_at).slice(0, 7)),
    ])
      if (into) add(into, openedAt, clocks);
  }
  const names = new Map(
    db
      .prepare('SELECT id, name FROM assets WHERE user_id = ?')
      .all(userId)
      .map((row) => [String(row.id), String(row.name)])
  );
  const breaches = (value: SlaGroup) =>
    value.response.breached + value.resolution.breached;
  return {
    since: first,
    until: last,
    assetId: filters.assetId ?? null,
    overall: group(overall),
    byPriority: [...priorities].map(([priority, value]) => ({
      priority,
      ...group(value),
    })),
    byAsset: [...assets]
      .map(([assetId, value]) => ({
        assetId,
        name:
          assetId === null ? 'No specific asset' : (names.get(assetId) ?? ''),
        ...group(value),
      }))
      .sort(
        (a, b) =>
          breaches(b) - breaches(a) ||
          b.orders - a.orders ||
          a.name.localeCompare(b.name)
      )
      .slice(0, SLA_REPORT_ASSET_LIMIT),
    byMonth: [...monthly].map(([month, value]) => ({
      month,
      ...group(value),
    })),
  };
}
