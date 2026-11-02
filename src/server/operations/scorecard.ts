import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { addWeeks, isoWeekOf, weekStart } from '@/lib/iso-week';
import { combineRuns } from '@/lib/oee';
import {
  assess,
  classifyWork,
  COMPLIANCE_WINDOW_SHARE,
  improving,
  scorecardMetrics,
  scorecardWindows,
  trendOf,
  type MetricGroup,
  type MetricKey,
  type MetricStatus,
  type MetricUnit,
  type ScorecardPeriod,
  type ScorecardWindow,
  type TargetBand,
  type Trend,
} from '@/lib/scorecard';
import type { scorecardFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { consumeLimits } from '../rate-limit';
import { bookedCosts, type BookedCost } from './costs';
import { correctiveReliability } from './reliability';
import { slaFromRow } from './sla';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const YEAR = 365.25 * DAY;
/** Stock within this distance of zero is none. */
const EPSILON = 1e-9;
/** Assets listed in the cost breakdown, highest cost first. */
export const SCORECARD_COST_ASSETS = 10;
/**
 * At the account limits (200,000 labor entries and ledger movements in one quarter) a
 * scorecard takes about 1.5 seconds, so each caller (an API token, or a signed-in person in
 * any workspace) opens at most 20 a minute, apart from the API's per-request limit.
 * Nothing is stored, so callers never share a budget.
 */
export const SCORECARD_RATE = { maximum: 20, windowMs: 60000 };

export type ScorecardFact = {
  key: string;
  label: string;
  unit: MetricUnit;
  current: number | null;
  previous: number | null;
};
export type ScorecardMetric = {
  key: MetricKey;
  name: string;
  group: MetricGroup;
  unit: MetricUnit;
  /** The standard metric this one follows, or null for FactoryMind's own. */
  reference: string | null;
  definition: string;
  target: TargetBand;
  value: number | null;
  previous: number | null;
  change: number | null;
  trend: Trend | null;
  improving: boolean | null;
  status: MetricStatus;
  /** Why there is no value or no status. */
  note: string | null;
  /** The figures behind the value, for both periods. */
  facts: ScorecardFact[];
};
export type CostShare = { current: number; previous: number };
export type CostBreakdown = {
  byType: (CostShare & { maintenanceType: string })[];
  byAsset: (CostShare & { assetId: string | null; name: string })[];
  /** Assets (and work on no asset) with cost in either period; byAsset shows the first ten. */
  assets: number;
};
export type MaintenanceScorecard = {
  period: ScorecardPeriod;
  current: ScorecardWindow;
  previous: ScorecardWindow;
  summary: Record<'onTarget' | 'watch' | 'offTarget' | 'noData', number>;
  metrics: ScorecardMetric[];
  costs: CostBreakdown;
  generatedAt: string;
};

type Span = { since: string; until: string; from: number; to: number };
type Reading = {
  value: number | null;
  facts: Record<string, number | null>;
  /** Why the value is missing. */
  note?: string;
  /** For bands on targets: the percentage of the work measured that met its target. */
  withinTarget?: number | null;
};
type Readings = Record<MetricKey, Reading>;

const FACTS: Record<MetricKey, [string, string, MetricUnit][]> = {
  plannedWork: [
    ['plannedHours', 'Planned labor hours', 'hours'],
    ['laborHours', 'All labor hours', 'hours'],
  ],
  reactiveWork: [
    ['reactiveHours', 'Reactive labor hours', 'hours'],
    [
      'unestimatedHours',
      'Hours on scheduled work without an estimate',
      'hours',
    ],
  ],
  pmCompliance: [
    ['onTime', 'On time', 'count'],
    ['late', 'Late or missed', 'count'],
    ['pending', 'Open, still within the allowance', 'count'],
  ],
  scheduleCompliance: [
    ['onTime', 'Completed in their week', 'count'],
    ['late', 'Late or missed', 'count'],
    ['pending', 'Open, week still running', 'count'],
  ],
  backlogWeeks: [
    ['openOrders', 'Open at the end of the period', 'count'],
    ['estimatedHours', 'Their estimated hours', 'hours'],
    ['unestimated', 'Open without an estimate', 'count'],
    ['crewHours', 'Crew hours a week', 'hours'],
  ],
  backlogAge: [
    ['oldestDays', 'Oldest open order', 'days'],
    ['olderThan30Days', 'Open longer than 30 days', 'count'],
  ],
  responseTime: [
    ['started', 'Orders started', 'count'],
    ['medianHours', 'Median response', 'hours'],
    ['measured', 'With a response target', 'count'],
    ['withinTargetPercent', 'Within their target', 'percent'],
  ],
  mttr: [
    ['repairs', 'Repairs completed', 'count'],
    ['medianHours', 'Median repair', 'hours'],
  ],
  mtbf: [
    ['failures', 'Failures', 'count'],
    ['availabilityPercent', 'Availability from MTBF and MTTR', 'percent'],
  ],
  oee: [
    ['runs', 'Production runs', 'count'],
    ['availabilityPercent', 'Availability', 'percent'],
    ['performancePercent', 'Performance', 'percent'],
    ['qualityPercent', 'Quality', 'percent'],
  ],
  maintenanceCost: [
    ['partsCost', 'Parts', 'money'],
    ['laborCost', 'Labor', 'money'],
    ['laborHours', 'Labor hours', 'hours'],
  ],
  inventoryValue: [['partsInStock', 'Parts in stock', 'count']],
  inventoryTurns: [
    ['issuedValue', 'Issued to work orders', 'money'],
    ['averageValue', 'Average stock value', 'money'],
  ],
  stockOuts: [
    ['partsOut', 'Parts that ran out', 'count'],
    ['stockedParts', 'Stocked parts', 'count'],
  ],
};
// Said of a band on the change when the previous figure is missing or zero.
const NO_COMPARISON =
  'The target is a change from the previous period, which had nothing to compare with.';
// Said of a band on targets when none of the work measured had one.
const NO_TARGETS =
  'None of this work had a service-level target for its priority to judge it by.';

const round = (value: number | null) =>
  value === null ? null : Math.round(value * 100) / 100;
const percent = (part: number, whole: number) =>
  whole > 0 ? (part / whole) * 100 : null;
const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}
function reading(
  value: number | null,
  facts: Record<string, number | null>,
  note?: string
): Reading {
  return {
    value: round(value),
    facts: Object.fromEntries(
      Object.entries(facts).map(([key, fact]) => [key, round(fact)])
    ),
    ...(value === null ? { note } : {}),
  };
}
const text = (value: unknown) => (value === null ? null : String(value));

/**
 * Labor hours on planned, reactive and other work, by whether each order was on the
 * weekly schedule when its work began.
 */
function workMix(db: DatabaseSync, userId: string, span: Span) {
  const rows = db
    .prepare(
      'SELECT w.maintenance_type, w.estimated_hours, w.scheduled_week, w.sla_responded_at, w.schedule_id IS NOT NULL OR w.meter_plan_id IS NOT NULL AS from_plan, (SELECT min(f.performed_at) FROM labor_entries f WHERE f.user_id = w.user_id AND f.work_order_id = w.id) AS first_labor, sum(l.hours) AS hours FROM labor_entries l JOIN work_orders w ON w.id = l.work_order_id AND w.user_id = l.user_id WHERE l.user_id = ? AND l.performed_at >= ? AND l.performed_at <= ? GROUP BY w.id'
    )
    .all(userId, span.since, span.until);
  const hours = { planned: 0, reactive: 0, unestimated: 0 };
  for (const row of rows) {
    // Work began at the earlier of its first start, which reopening does not erase, and
    // the first labor booked.
    const firstLabor = String(row.first_labor);
    const firstStart = text(row.sla_responded_at);
    const kind = classifyWork({
      maintenanceType: text(row.maintenance_type),
      fromPlan: Number(row.from_plan) === 1,
      estimatedHours:
        row.estimated_hours === null ? null : Number(row.estimated_hours),
      scheduledWeek: text(row.scheduled_week),
      beganAt:
        firstStart !== null && firstStart < firstLabor
          ? firstStart
          : firstLabor,
    });
    hours[kind] += Number(row.hours);
  }
  const total = hours.planned + hours.reactive + hours.unestimated;
  const empty = 'No labor was booked in this period.';
  return {
    plannedWork: reading(
      percent(hours.planned, total),
      { plannedHours: hours.planned, laborHours: total },
      empty
    ),
    reactiveWork: reading(
      percent(hours.reactive, total),
      { reactiveHours: hours.reactive, unestimatedHours: hours.unestimated },
      empty
    ),
  };
}

/** The ISO weeks that begin in the window; a quarter has at most 14. */
function weeksBeginning(span: Span) {
  const weeks: string[] = [];
  let week = isoWeekOf(span.from);
  if (weekStart(week)! < span.from) week = addWeeks(week, 1);
  for (; weekStart(week)! <= span.to; week = addWeeks(week, 1))
    weeks.push(week);
  return weeks;
}

/**
 * Schedule compliance of the orders scheduled for the weeks that begin in the window,
 * judged now: an open order counts as missed once its week has ended.
 */
function scheduleCompliance(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
) {
  const weeks = weeksBeginning(span);
  const rows = weeks.length
    ? db
        .prepare(
          `SELECT scheduled_week, completed_at FROM work_orders WHERE user_id = ? AND status != 'cancelled' AND scheduled_week IN (${weeks.map(() => '?').join(', ')})`
        )
        .all(userId, ...weeks)
    : [];
  const counts = { onTime: 0, late: 0, pending: 0 };
  for (const row of rows) {
    const weekEnd = weekStart(String(row.scheduled_week))! + WEEK;
    if (row.completed_at !== null)
      counts[
        Date.parse(String(row.completed_at)) < weekEnd ? 'onTime' : 'late'
      ]++;
    else counts[weekEnd <= now ? 'late' : 'pending']++;
  }
  return reading(
    percent(counts.onTime, counts.onTime + counts.late),
    counts,
    'No work order was scheduled for a week beginning in this period, or every one is still within its week.'
  );
}

/**
 * PM compliance of the preventive and inspection orders due in the window, judged now: an
 * open order counts as missed once its allowance has passed.
 */
function pmCompliance(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
) {
  const planned = db
    .prepare(
      "SELECT w.due_at, w.completed_at, s.interval_days FROM work_orders w LEFT JOIN maintenance_schedules s ON s.id = w.schedule_id AND s.user_id = w.user_id WHERE w.user_id = ? AND w.status != 'cancelled' AND w.maintenance_type IN ('preventive','inspection') AND w.due_at >= ? AND w.due_at <= ?"
    )
    .all(userId, span.since, span.until);
  const pm = { onTime: 0, late: 0, pending: 0 };
  for (const row of planned) {
    const allowance =
      row.interval_days === null
        ? 0
        : Number(row.interval_days) * COMPLIANCE_WINDOW_SHARE * DAY;
    const deadline = Date.parse(String(row.due_at)) + allowance;
    if (row.completed_at !== null)
      pm[
        Date.parse(String(row.completed_at)) <= deadline ? 'onTime' : 'late'
      ]++;
    else pm[deadline < now ? 'late' : 'pending']++;
  }
  return reading(
    percent(pm.onTime, pm.onTime + pm.late),
    pm,
    'No preventive work or inspection was due in this period, or what was due is still within its allowance.'
  );
}

/**
 * Work orders open or in progress at the end of the window: their estimated hours against
 * the weekly hours of the crew, and their age. Orders completed or cancelled later were
 * still open then. The crew is the technicians active now, with their current hours.
 */
function backlog(db: DatabaseSync, userId: string, span: Span) {
  const end = span.until;
  const open = db
    .prepare(
      "SELECT count(*) AS orders, coalesce(sum(estimated_hours), 0) AS hours, count(*) FILTER (WHERE estimated_hours IS NULL) AS unestimated, avg(julianday(?) - julianday(created_at)) AS mean_days, max(julianday(?) - julianday(created_at)) AS oldest_days, count(*) FILTER (WHERE julianday(?) - julianday(created_at) > 30) AS old FROM work_orders WHERE user_id = ? AND created_at <= ? AND (status IN ('open','in_progress') OR (status = 'completed' AND completed_at > ?) OR (status = 'cancelled' AND updated_at > ?))"
    )
    .get(end, end, end, userId, end, end, end)!;
  const crewHours = Number(
    db
      .prepare(
        'SELECT coalesce(sum(weekly_hours), 0) AS hours FROM technicians WHERE user_id = ? AND active = 1'
      )
      .get(userId)!.hours
  );
  const orders = Number(open.orders);
  const hours = Number(open.hours);
  const unestimated = Number(open.unestimated);
  return {
    backlogWeeks: reading(
      crewHours > 0 && (unestimated < orders || orders === 0)
        ? hours / crewHours
        : null,
      { openOrders: orders, estimatedHours: hours, unestimated, crewHours },
      crewHours > 0
        ? 'None of the work orders open at the end of this period has an estimate.'
        : 'No active technician has weekly hours, so there is no crew to measure the backlog against.'
    ),
    backlogAge: reading(
      orders ? Number(open.mean_days) : null,
      {
        oldestDays: orders ? Number(open.oldest_days) : null,
        olderThan30Days: Number(open.old),
      },
      'No work order was open at the end of this period.'
    ),
  };
}

/**
 * Hours from opening to first start of the reactive work first started in the window, as
 * the service-level response clock records them, and how many of those that ran the
 * clock met their priority's target.
 */
function responseTime(
  db: DatabaseSync,
  userId: string,
  span: Span,
  now: number
): Reading {
  const rows = db
    .prepare(
      "SELECT created_at, status, sla_response_due_at, sla_responded_at, sla_response_breached_at, sla_resolution_due_at, sla_resolved_at, sla_resolution_breached_at FROM work_orders WHERE user_id = ? AND (maintenance_type IS NULL OR maintenance_type = 'corrective') AND sla_responded_at >= ? AND sla_responded_at <= ?"
    )
    .all(userId, span.since, span.until);
  const hours = rows.map(
    (row) =>
      (Date.parse(String(row.sla_responded_at)) -
        Date.parse(String(row.created_at))) /
      HOUR
  );
  const states = rows
    .map((row) => slaFromRow(row, now).response?.state)
    .filter((state) => state !== undefined);
  const met = states.filter((state) => state === 'met').length;
  const withinTarget = percent(met, states.length);
  return {
    ...reading(
      mean(hours),
      {
        started: rows.length,
        medianHours: median(hours),
        measured: states.length,
        withinTargetPercent: withinTarget,
      },
      'No corrective or unclassified work order was first started in this period.'
    ),
    withinTarget: round(withinTarget),
  };
}

/** MTTR and MTBF exactly as the reliability report defines them for the same window. */
function reliability(db: DatabaseSync, userId: string, span: Span) {
  // A period that began this very millisecond has no time to measure yet.
  const corrective =
    span.from < span.to
      ? correctiveReliability(db, userId, span.since, span.until)
      : null;
  return {
    mttr: reading(
      corrective?.mttrHours ?? null,
      {
        repairs: corrective?.repairsCompleted ?? 0,
        medianHours: corrective?.medianRepairHours ?? null,
      },
      'No corrective work on an asset was completed in this period.'
    ),
    mtbf: reading(
      corrective?.mtbfHours ?? null,
      {
        failures: corrective?.failures ?? 0,
        availabilityPercent: corrective?.availabilityPercent ?? null,
      },
      'No failure was reported in this period.'
    ),
  };
}

function oee(db: DatabaseSync, userId: string, span: Span) {
  const runs = db
    .prepare(
      'SELECT planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count FROM production_runs WHERE user_id = ? AND started_at >= ? AND started_at <= ?'
    )
    .all(userId, span.since, span.until)
    .map((row) => ({
      plannedMinutes: Number(row.planned_minutes),
      downtimeMinutes: Number(row.downtime_minutes),
      idealCycleSeconds: Number(row.ideal_cycle_seconds),
      totalCount: Number(row.total_count),
      goodCount: Number(row.good_count),
    }));
  const figures = combineRuns(runs);
  return reading(
    figures.oeePercent,
    {
      runs: runs.length,
      availabilityPercent: figures.availabilityPercent,
      performancePercent: figures.performancePercent,
      qualityPercent: figures.qualityPercent,
    },
    'No production run started in this period.'
  );
}

function cost(rows: BookedCost[]) {
  const sum = (pick: (row: BookedCost) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const parts = sum((row) => row.parts);
  const labor = sum((row) => row.labor);
  return reading(parts + labor, {
    partsCost: parts,
    laborCost: labor,
    laborHours: sum((row) => row.hours),
  });
}

/**
 * A part's balance at an instant: the balance after its last movement up to then, or 0.
 * Finding the latest time first and then the latest row at that time keeps the lookup on
 * the part's own ledger index. Left to choose, SQLite walks the account's movements by
 * date instead, which takes seconds at the ledger limit and gets worse when an import or
 * a receipt dates many movements alike.
 */
const balanceAt = (instant: string) =>
  `coalesce((SELECT t.balance_after FROM part_transactions t INDEXED BY part_transactions_part WHERE t.user_id = p.user_id AND t.part_id = p.id AND t.created_at = (SELECT max(m.created_at) FROM part_transactions m WHERE m.user_id = p.user_id AND m.part_id = p.id AND m.created_at <= ${instant}) ORDER BY t.rowid DESC LIMIT 1), 0)`;

/**
 * Stock value, turns and stock-outs from the stock ledger. Values use each part's
 * current average cost, as the ledger does not keep past averages.
 */
function stores(db: DatabaseSync, userId: string, span: Span) {
  const stockAt = (instant: string) => {
    const rows = db
      .prepare(
        `SELECT p.unit_cost, ${balanceAt('?')} AS balance FROM parts p WHERE p.user_id = ?`
      )
      .all(instant, userId)
      .map((row) => ({
        value: Number(row.balance) * Number(row.unit_cost),
        held: Number(row.balance) > EPSILON,
      }));
    return {
      value: rows.reduce((sum, row) => sum + row.value, 0),
      parts: rows.filter((row) => row.held).length,
    };
  };
  const opening = stockAt(new Date(span.from - 1).toISOString());
  const closing = stockAt(span.until);
  const issued = Number(
    db
      .prepare(
        "SELECT coalesce(sum(-quantity * unit_cost), 0) AS value FROM part_transactions WHERE user_id = ? AND kind IN ('issue','return') AND created_at >= ? AND created_at <= ?"
      )
      .get(userId, span.since, span.until)!.value
  );
  const average = (opening.value + closing.value) / 2;
  // A stocked part ran out when it had nothing at the start (or when it was added during
  // the period) or a movement in the period emptied it.
  const stocked = db
    .prepare(
      `SELECT ${balanceAt('max(p.created_at, ?)')} AS opening, EXISTS (SELECT 1 FROM part_transactions t WHERE t.user_id = p.user_id AND t.part_id = p.id AND t.created_at >= ? AND t.created_at <= ? AND t.balance_after <= ?) AS emptied FROM parts p WHERE p.user_id = ? AND p.active = 1 AND p.reorder_point > 0 AND p.created_at <= ?`
    )
    .all(span.since, span.since, span.until, EPSILON, userId, span.until);
  const out = stocked.filter(
    (row) => Number(row.opening) <= EPSILON || Number(row.emptied) === 1
  ).length;
  return {
    inventoryValue: reading(closing.value, { partsInStock: closing.parts }),
    inventoryTurns: reading(
      average > 0
        ? (issued * YEAR) / (span.to - span.from + 1) / average
        : null,
      { issuedValue: issued, averageValue: average },
      'No stock was held in this period.'
    ),
    stockOuts: reading(
      percent(out, stocked.length),
      { partsOut: out, stockedParts: stocked.length },
      'No active part has a reorder point.'
    ),
  };
}

function measure(
  db: DatabaseSync,
  userId: string,
  period: ScorecardWindow,
  now: number
): { readings: Readings; costs: BookedCost[] } {
  const span: Span = {
    since: period.since,
    until: period.until,
    from: Date.parse(period.since),
    to: Date.parse(period.until),
  };
  const costs = bookedCosts(db, userId, span.since, span.until);
  return {
    readings: {
      ...workMix(db, userId, span),
      pmCompliance: pmCompliance(db, userId, span, now),
      scheduleCompliance: scheduleCompliance(db, userId, span, now),
      ...backlog(db, userId, span),
      responseTime: responseTime(db, userId, span, now),
      ...reliability(db, userId, span),
      oee: oee(db, userId, span),
      maintenanceCost: cost(costs),
      ...stores(db, userId, span),
    },
    costs,
  };
}

function metric(
  key: MetricKey,
  current: Reading,
  previous: Reading
): ScorecardMetric {
  const definition = scorecardMetrics[key];
  const target: TargetBand = definition.target;
  const status = assess(
    target,
    current.value,
    previous.value,
    current.withinTarget ?? null
  );
  return {
    key,
    name: definition.name,
    group: definition.group,
    unit: definition.unit,
    reference: definition.reference,
    definition: definition.definition,
    target,
    value: current.value,
    previous: previous.value,
    change:
      current.value === null || previous.value === null
        ? null
        : round(current.value - previous.value),
    trend: trendOf(current.value, previous.value),
    improving: improving(target, current.value, previous.value),
    status,
    note:
      current.note ??
      (status !== 'no-data'
        ? null
        : target.measure === 'targets'
          ? NO_TARGETS
          : NO_COMPARISON),
    facts: FACTS[key].map(([fact, label, unit]) => ({
      key: fact,
      label,
      unit,
      current: current.facts[fact],
      previous: previous.facts[fact],
    })),
  };
}

function breakdown(
  db: DatabaseSync,
  userId: string,
  current: BookedCost[],
  previous: BookedCost[]
): CostBreakdown {
  const split = <K>(key: (row: BookedCost) => K) => {
    const groups = new Map<K, CostShare>();
    for (const [rows, side] of [
      [current, 'current'],
      [previous, 'previous'],
    ] as const)
      for (const row of rows) {
        const share = groups.get(key(row)) ?? { current: 0, previous: 0 };
        share[side] += row.parts + row.labor;
        groups.set(key(row), share);
      }
    return [...groups].map(([group, share]) => ({
      group,
      current: round(share.current)!,
      previous: round(share.previous)!,
    }));
  };
  const rank =
    <T extends CostShare>(name: (item: T) => string) =>
    (a: T, b: T) =>
      b.current - a.current ||
      b.previous - a.previous ||
      name(a).localeCompare(name(b));
  const names = new Map(
    db
      .prepare('SELECT id, name FROM assets WHERE user_id = ?')
      .all(userId)
      .map((row) => [String(row.id), String(row.name)])
  );
  const assets = split((row) => row.asset)
    .map(({ group, current, previous }) => ({
      assetId: group,
      name: group === null ? 'No specific asset' : (names.get(group) ?? ''),
      current,
      previous,
    }))
    .sort(rank((item) => item.name));
  return {
    byType: split((row) => row.type)
      .map(({ group, current, previous }) => ({
        maintenanceType: group,
        current,
        previous,
      }))
      .sort(rank((item) => item.maintenanceType)),
    byAsset: assets.slice(0, SCORECARD_COST_ASSETS),
    assets: assets.length,
  };
}

/**
 * The maintenance KPI scorecard for the month or quarter containing `at` (default now)
 * and the period before: each metric with its definition, value, previous value, trend
 * and status against its target band, and the maintenance cost by type and asset.
 */
export function maintenanceScorecard(
  db: DatabaseSync,
  userId: string,
  caller: string,
  filters: z.infer<typeof scorecardFiltersSchema>,
  now = Date.now()
): MaintenanceScorecard {
  const windows = scorecardWindows(
    filters.period,
    filters.at ? Date.parse(filters.at) : now,
    now
  );
  if (!windows)
    throw new ApiError(
      400,
      'INVALID_PERIOD',
      'That period has not started yet. Choose a date up to now.'
    );
  consumeLimits(db, caller, [{ scope: 'scorecard', ...SCORECARD_RATE }], now);
  const current = measure(db, userId, windows.current, now);
  const previous = measure(db, userId, windows.previous, now);
  const metrics = (Object.keys(scorecardMetrics) as MetricKey[]).map((key) =>
    metric(key, current.readings[key], previous.readings[key])
  );
  const count = (status: MetricStatus) =>
    metrics.filter((item) => item.status === status).length;
  return {
    period: filters.period,
    current: windows.current,
    previous: windows.previous,
    summary: {
      onTarget: count('on-target'),
      watch: count('watch'),
      offTarget: count('off-target'),
      noData: count('no-data'),
    },
    metrics,
    costs: breakdown(db, userId, current.costs, previous.costs),
    generatedAt: new Date(now).toISOString(),
  };
}
