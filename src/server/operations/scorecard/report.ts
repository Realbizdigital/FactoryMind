import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  assess,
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
import type { scorecardFiltersSchema } from '../../contracts';
import { ApiError } from '../../errors';
import { consumeLimits } from '../../rate-limit';
import { bookedCosts, type BookedCost } from '../costs';
import { cost, oee, reliability, stores } from './asset-measures';
import { type Reading, type Readings, round, type Span } from './readings';
import {
  backlog,
  pmCompliance,
  responseTime,
  scheduleCompliance,
  workMix,
} from './work-measures';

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
