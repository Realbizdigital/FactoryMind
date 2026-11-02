import { weekStart } from './iso-week';

/**
 * Reporting periods, target bands and trends for the maintenance KPI scorecard.
 *
 * Periods are UTC calendar months and quarters. A finished period is compared with the
 * whole period before it. A period still running is reported up to now and compared with
 * the same elapsed span at the start of the period before, so totals such as cost
 * compare like with like.
 */
export const scorecardPeriods = ['month', 'quarter'] as const;
export type ScorecardPeriod = (typeof scorecardPeriods)[number];

export type ScorecardWindow = {
  /** For example "October 2026" or "Q4 2026". */
  label: string;
  /** First instant of the window. */
  since: string;
  /** Last instant of the window, inclusive like other report windows. */
  until: string;
  /** Start of the next period: the end of this one, exclusive. */
  periodEnd: string;
  /** The window covers only the start of the period. */
  partial: boolean;
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const iso = (time: number) => new Date(time).toISOString();

/** First instant of the period containing `at`, and of the period after it. */
function bounds(kind: ScorecardPeriod, at: number): [number, number] {
  const date = new Date(at);
  const span = kind === 'month' ? 1 : 3;
  const month = date.getUTCMonth() - (date.getUTCMonth() % span);
  // setUTCFullYear keeps years below 100 as given; Date.UTC would move them to 19xx.
  const first = (offset: number) =>
    new Date(0).setUTCFullYear(date.getUTCFullYear(), month + offset, 1);
  return [first(0), first(span)];
}

export function periodLabel(kind: ScorecardPeriod, start: number) {
  const date = new Date(start);
  return kind === 'month'
    ? `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
    : `Q${date.getUTCMonth() / 3 + 1} ${date.getUTCFullYear()}`;
}

function span(
  kind: ScorecardPeriod,
  start: number,
  end: number,
  last: number
): ScorecardWindow {
  return {
    label: periodLabel(kind, start),
    since: iso(start),
    until: iso(last),
    periodEnd: iso(end),
    partial: last < end - 1,
  };
}

/**
 * The period containing `at` and the one before it, as inclusive windows. Null when the
 * period has not started by `now`.
 */
export function scorecardWindows(
  kind: ScorecardPeriod,
  at: number,
  now: number
): { current: ScorecardWindow; previous: ScorecardWindow } | null {
  const [start, end] = bounds(kind, at);
  if (start > now) return null;
  const [previousStart] = bounds(kind, start - 1);
  const last = Math.min(end - 1, now);
  const previousLast =
    last < end - 1
      ? Math.min(start - 1, previousStart + (last - start))
      : start - 1;
  return {
    current: span(kind, start, end, last),
    previous: span(kind, previousStart, start, previousLast),
  };
}

/** The `count` periods up to the one containing `now`, newest first, for choosing one. */
export function recentPeriods(
  kind: ScorecardPeriod,
  now: number,
  count: number
) {
  const periods: { start: string; label: string }[] = [];
  let [start] = bounds(kind, now);
  for (let index = 0; index < count; index++) {
    periods.push({ start: iso(start), label: periodLabel(kind, start) });
    [start] = bounds(kind, start - 1);
  }
  return periods;
}

export type Range = { min: number | null; max: number | null };
/**
 * Where a metric should be. `measure` says what the ranges apply to: the value itself;
 * its percentage change from the previous period, for metrics such as repair time whose
 * right level depends on the equipment; or, for `targets`, the percentage of the work
 * measured that met its priority's service-level target. Values in `good` are on target,
 * values in `watch` (which contains `good`) need watching, anything else is off target.
 * `better` is always the direction of the value.
 */
export type TargetBand = {
  better: 'higher' | 'lower' | 'within';
  measure: 'value' | 'change' | 'targets';
  good: Range;
  watch: Range;
  /** Where the band comes from. */
  basis: string;
};
export type MetricStatus = 'on-target' | 'watch' | 'off-target' | 'no-data';
export type Trend = 'up' | 'down' | 'flat';

const inside = (value: number, range: Range) =>
  (range.min === null || value >= range.min) &&
  (range.max === null || value <= range.max);

/** Percentage change from `previous`; null without both values or from zero. */
export function percentChange(value: number | null, previous: number | null) {
  if (value === null || previous === null || previous === 0) return null;
  return ((value - previous) / Math.abs(previous)) * 100;
}

/**
 * A metric's status. `withinTarget` is the percentage of its work that met its
 * service-level target, which a band on `targets` judges; null when none had a target.
 */
export function assess(
  band: TargetBand,
  value: number | null,
  previous: number | null,
  withinTarget: number | null = null
): MetricStatus {
  const measured =
    value === null
      ? null
      : band.measure === 'value'
        ? value
        : band.measure === 'change'
          ? percentChange(value, previous)
          : withinTarget;
  if (measured === null) return 'no-data';
  if (inside(measured, band.good)) return 'on-target';
  return inside(measured, band.watch) ? 'watch' : 'off-target';
}

/** Changes within 1% of the previous value are flat, so rounding noise is not a trend. */
export function trendOf(
  value: number | null,
  previous: number | null
): Trend | null {
  if (value === null || previous === null) return null;
  const change = value - previous;
  if (Math.abs(change) <= Math.abs(previous) * 0.01) return 'flat';
  return change > 0 ? 'up' : 'down';
}

function distance(value: number, range: Range) {
  if (range.min !== null && value < range.min) return range.min - value;
  if (range.max !== null && value > range.max) return value - range.max;
  return 0;
}

/**
 * Whether the metric moved the right way: towards higher or lower values, or closer to
 * a target range. Null when it did not move, cannot be compared, or (for bands on the
 * change itself, such as cost) has no better direction.
 */
export function improving(
  band: TargetBand,
  value: number | null,
  previous: number | null
): boolean | null {
  const trend = trendOf(value, previous);
  if (trend === null || trend === 'flat') return null;
  if (band.better === 'higher') return trend === 'up';
  if (band.better === 'lower') return trend === 'down';
  if (band.measure === 'change') return null;
  const before = distance(previous!, band.good);
  const after = distance(value!, band.good);
  return after === before ? null : after < before;
}

/** A PM is on time up to this share of its interval after the due date. */
export const COMPLIANCE_WINDOW_SHARE = 0.1;

export type WorkClass = 'planned' | 'reactive' | 'unestimated';
/**
 * Classify work for the planned and reactive work percentages. Preventive work,
 * inspections and work from a schedule or meter plan are planned by their plan. Other
 * work is planned when it carries an estimate and was scheduled for the week it began in
 * or an earlier one, so it was on the weekly schedule when it began. Work that was not,
 * because it has no scheduled week or was scheduled for a later one, broke into the
 * schedule and is reactive. Scheduled work without an estimate is neither.
 */
export function classifyWork(order: {
  maintenanceType: string | null;
  fromPlan: boolean;
  estimatedHours: number | null;
  scheduledWeek: string | null;
  beganAt: string;
}): WorkClass {
  if (
    order.fromPlan ||
    order.maintenanceType === 'preventive' ||
    order.maintenanceType === 'inspection'
  )
    return 'planned';
  const weekBegins =
    order.scheduledWeek === null ? null : weekStart(order.scheduledWeek);
  if (weekBegins === null || weekBegins > Date.parse(order.beganAt))
    return 'reactive';
  return order.estimatedHours === null ? 'unestimated' : 'planned';
}

export type MetricUnit =
  'percent' | 'hours' | 'days' | 'weeks' | 'money' | 'turns' | 'count';
export type MetricGroup = 'work' | 'reliability' | 'cost' | 'stores';
export const metricGroups: { key: MetricGroup; name: string }[] = [
  { key: 'work', name: 'Work management' },
  { key: 'reliability', name: 'Equipment reliability' },
  { key: 'cost', name: 'Maintenance cost' },
  { key: 'stores', name: 'Stores' },
];

const percentAbove = (good: number, watch: number, basis: string) =>
  ({
    better: 'higher',
    measure: 'value',
    good: { min: good, max: null },
    watch: { min: watch, max: null },
    basis,
  }) satisfies TargetBand;
const atMost = (good: number, watch: number, basis: string) =>
  ({
    better: 'lower',
    measure: 'value',
    good: { min: null, max: good },
    watch: { min: null, max: watch },
    basis,
  }) satisfies TargetBand;
const stable = (basis: string) =>
  ({
    better: 'within',
    measure: 'change',
    good: { min: -10, max: 10 },
    watch: { min: -25, max: 25 },
    basis,
  }) satisfies TargetBand;
const BENCHMARK = 'Commonly cited best-practice level; set your own.';
const withinTargets = (good: number, watch: number, basis: string) =>
  ({
    better: 'lower',
    measure: 'targets',
    good: { min: good, max: null },
    watch: { min: watch, max: null },
    basis,
  }) satisfies TargetBand;

/** Every scorecard metric in display order, with its definition and target band. */
export const scorecardMetrics = {
  plannedWork: {
    name: 'Planned work',
    group: 'work',
    unit: 'percent',
    reference: 'SMRP planned work',
    definition:
      'Labor hours booked in the period on planned work, as a percentage of all maintenance labor hours. Work is planned when it is preventive or an inspection, came from a schedule or meter plan, or carries an estimate and was scheduled for the week it began in or an earlier one.',
    target: percentAbove(85, 70, BENCHMARK),
  },
  reactiveWork: {
    name: 'Reactive work',
    group: 'work',
    unit: 'percent',
    reference: 'SMRP reactive work',
    definition:
      'Labor hours booked in the period on corrective and unclassified work that broke into the weekly schedule, because it had no scheduled week or was scheduled for a later one when it began, as a percentage of all maintenance labor hours.',
    target: atMost(10, 20, BENCHMARK),
  },
  pmCompliance: {
    name: 'PM compliance',
    group: 'work',
    unit: 'percent',
    reference: 'SMRP PM & PdM compliance',
    definition:
      'Preventive and inspection work orders due in the period that were completed on time, as a percentage of those due. Orders from a schedule are on time up to 10% of its interval after the due date, others by the due date. Cancelled orders and open ones still within that allowance are left out.',
    target: percentAbove(90, 80, BENCHMARK),
  },
  scheduleCompliance: {
    name: 'Schedule compliance',
    group: 'work',
    unit: 'percent',
    reference: 'SMRP schedule compliance (work orders)',
    definition:
      'Work orders scheduled for a week beginning in the period that were completed by the end of that week, as a percentage of those scheduled. Cancelled orders, and open ones whose week is still running, are left out.',
    target: percentAbove(90, 80, BENCHMARK),
  },
  backlogWeeks: {
    name: 'Backlog',
    group: 'work',
    unit: 'weeks',
    reference: 'SMRP backlog, in crew-weeks',
    definition:
      'Estimated hours of the work orders open or in progress at the end of the period divided by the weekly hours of the active technicians: weeks of work for the crew.',
    target: {
      better: 'within',
      measure: 'value',
      good: { min: 2, max: 4 },
      watch: { min: 1, max: 6 },
      basis:
        'Common planning guideline of two to four weeks of work; less leaves the crew idle, more lets work wait.',
    },
  },
  backlogAge: {
    name: 'Backlog age',
    group: 'work',
    unit: 'days',
    reference: null,
    definition:
      'Mean age in days of the open and in-progress work orders at the end of the period.',
    target: atMost(
      28,
      56,
      'FactoryMind default, in line with a backlog of up to four weeks.'
    ),
  },
  responseTime: {
    name: 'Response time',
    group: 'work',
    unit: 'hours',
    reference: null,
    definition:
      'Mean hours from corrective and unclassified work orders being opened to their first start, for orders first started in the period: the service-level response clock, which keeps the first start when work is reopened.',
    target: withinTargets(
      90,
      80,
      "Share of those responses within their priority's response target; FactoryMind default of nine in ten."
    ),
  },
  mttr: {
    name: 'Mean time to repair',
    group: 'reliability',
    unit: 'hours',
    reference: 'SMRP mean time to repair (MTTR)',
    definition:
      'Mean hours from start to completion of corrective work orders on assets completed in the period, as in the reliability report.',
    target: {
      better: 'lower',
      measure: 'change',
      good: { min: null, max: 5 },
      watch: { min: null, max: 20 },
      basis:
        'Change from the previous period: the right repair time depends on the equipment.',
    },
  },
  mtbf: {
    name: 'Mean time between failures',
    group: 'reliability',
    unit: 'hours',
    reference: 'SMRP mean time between failures (MTBF)',
    definition:
      'Hours the assets were in service during the period divided by the corrective work orders raised on them in the period and not cancelled, as in the reliability report.',
    target: {
      better: 'higher',
      measure: 'change',
      good: { min: -5, max: null },
      watch: { min: -20, max: null },
      basis:
        'Change from the previous period: the right failure rate depends on the equipment.',
    },
  },
  oee: {
    name: 'Overall equipment effectiveness',
    group: 'reliability',
    unit: 'percent',
    reference: 'SMRP overall equipment effectiveness (OEE)',
    definition:
      'Availability × performance × quality of the production runs started in the period, as in the OEE report.',
    target: percentAbove(85, 60, 'World-class OEE in TPM (Nakajima).'),
  },
  maintenanceCost: {
    name: 'Maintenance cost',
    group: 'cost',
    unit: 'money',
    reference: null,
    definition:
      'Parts booked to work orders (net of returns) and labor performed in the period, at recorded costs and rates. The breakdown below splits it by maintenance type and asset.',
    target: stable(
      'Change from the previous period; compare it with your budget.'
    ),
  },
  inventoryValue: {
    name: 'Inventory value',
    group: 'stores',
    unit: 'money',
    reference: 'SMRP inventory value',
    definition:
      "Stock on hand at the end of the period, valued at each part's current average cost.",
    target: stable('Change from the previous period.'),
  },
  inventoryTurns: {
    name: 'Inventory turns',
    group: 'stores',
    unit: 'turns',
    reference: 'SMRP stores inventory turns',
    definition:
      'Value of parts issued to work orders (net of returns) in the period at a yearly rate, divided by the average stock value at the start and end of the period.',
    target: percentAbove(
      2,
      1,
      'Commonly cited level for maintenance stores; set your own.'
    ),
  },
  stockOuts: {
    name: 'Stock-outs',
    group: 'stores',
    unit: 'percent',
    reference: 'SMRP stock outs, from the stock ledger',
    definition:
      'Stocked parts (active, with a reorder point) that had nothing on hand at any time in the period, as a percentage of stocked parts.',
    target: atMost(2, 5, BENCHMARK),
  },
} satisfies Record<
  string,
  {
    name: string;
    group: MetricGroup;
    unit: MetricUnit;
    reference: string | null;
    definition: string;
    target: TargetBand;
  }
>;
export type MetricKey = keyof typeof scorecardMetrics;
