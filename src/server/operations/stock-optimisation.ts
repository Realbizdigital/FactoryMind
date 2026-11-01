import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  abcClasses,
  cycleServiceLevel,
  DEMAND_PERIODS,
  MINIMUM_PERIODS,
  stockPolicy,
  summariseDemand,
  xyzClass,
  YEAR_DAYS,
  type AbcClass,
  type DemandModel,
  type DemandPeriod,
  type XyzClass,
} from '@/lib/stock-optimisation';
import type { optimisationFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { activeParts, reorderState, type Part } from './inventory';

const DAY = 86400000;

export type OptimisationParameters = {
  period: DemandPeriod;
  periods: number;
  until: string;
  leadTimeDays: number;
  serviceLevel: number;
  orderingCost: number;
  holdingRate: number;
};
export type OptimisationStatus = 'recommended' | 'no-demand' | 'short-history';
export type PartOptimisation = {
  partId: string;
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  version: number;
  onHand: number;
  onOrder: number;
  /** Position by annual usage value, 1 for the highest. */
  rank: number;
  abc: AbcClass;
  /** Null without demand, or with too short a history to judge its variability. */
  xyz: XyzClass | null;
  status: OptimisationStatus;
  /** Why there is no recommendation. */
  note: string | null;
  demand: {
    /** Whole periods since the part was created, up to the periods analysed. */
    periods: number;
    /** Net demand in each of those periods, oldest first. */
    values: number[];
    mean: number;
    standardDeviation: number;
    coefficientOfVariation: number | null;
    annual: number;
    annualUsageValue: number;
    /** Every issue and return was a whole number of units. */
    wholeUnits: boolean;
  };
  leadTimeDemand: {
    model: DemandModel;
    mean: number;
    standardDeviation: number;
  } | null;
  current: {
    reorderPoint: number;
    reorderQuantity: number;
    /** What the reorder point achieves under the model; null when reordering is off. */
    serviceLevel: number | null;
    reorderNeeded: boolean;
  };
  recommended: {
    reorderPoint: number;
    safetyStock: number;
    /** Null for a part without a unit cost, whose holding cost is unknown. */
    reorderQuantity: number | null;
    serviceLevel: number;
    /** With both recommended settings, by the reorder rule. */
    reorderNeeded: boolean;
    suggestedOrderQuantity: number;
  } | null;
  /** Applying the recommendation would change a setting. */
  changes: boolean;
};
type ClassTotals = { parts: number; annualUsageValue: number };
export type StockOptimisation = {
  parameters: OptimisationParameters;
  window: { since: string; until: string; periodDays: number };
  summary: {
    parts: number;
    recommended: number;
    noDemand: number;
    shortHistory: number;
    changes: number;
    annualUsageValue: number;
    classes: Record<AbcClass, ClassTotals>;
    /** Parts by ABC and XYZ class together, such as AX; parts without XYZ are left out. */
    matrix: Record<`${AbcClass}${XyzClass}`, number>;
    reorderNeeded: { current: number; recommended: number };
  };
  items: PartOptimisation[];
  total: number;
  limit: number;
  offset: number;
};

type Filters = z.infer<typeof optimisationFiltersSchema>;
type Window = { since: number; until: number; length: number };
type History = {
  /** Net quantity and value by period, numbered back from the end: 0 is the latest. */
  periods: Map<number, { quantity: number; value: number }>;
  wholeUnits: boolean;
};

const significant = (value: number, digits = 6) =>
  Number(value.toPrecision(digits));
const money = (value: number) => Math.round(value * 100) / 100;
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** Whole periods ending at `until`, which may lie at most five minutes ahead. */
function optimisationWindow(
  parameters: { period: DemandPeriod; periods: number; until?: string },
  now: number
): Window {
  const until =
    parameters.until === undefined ? now : Date.parse(parameters.until);
  if (until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'End the analysis no more than five minutes in the future.'
    );
  const length = DEMAND_PERIODS[parameters.period].days * DAY;
  return { since: until - parameters.periods * length, until, length };
}

/**
 * Net demand by part and period from the stock ledger. A work order's use of a part, its
 * issues less its returns in the window, counts once, dated by its first issue: a return
 * then never turns demand negative or lands in another period than the issue it undoes,
 * and returns of parts issued before the window are left out with their issues. Count
 * adjustments and receipts are not demand. Reads at most the ledger limit of movements.
 */
function demandHistory(
  db: DatabaseSync,
  userId: string,
  window: Window,
  partId?: string
) {
  const until = new Date(window.until).toISOString();
  const values: SQLInputValue[] = [
    until,
    window.length,
    userId,
    new Date(window.since).toISOString(),
    until,
  ];
  if (partId) values.push(partId);
  // Rounding to the millisecond undoes julianday's floating-point error, so movements on
  // a period boundary fall in the right period.
  const rows = db
    .prepare(
      `SELECT part_id, CAST(round((julianday(?) - julianday(first_issue)) * 86400000) AS INTEGER) / CAST(? AS INTEGER) AS period, sum(used) AS quantity, sum(value) AS value, min(whole) AS whole FROM (SELECT part_id, min(created_at) FILTER (WHERE kind = 'issue') AS first_issue, max(0, sum(-quantity)) AS used, max(0, sum(-quantity * unit_cost)) AS value, min(quantity = round(quantity)) AS whole FROM part_transactions WHERE user_id = ? AND kind IN ('issue','return') AND created_at > ? AND created_at <= ?${partId ? ' AND part_id = ?' : ''} GROUP BY part_id, work_order_id) WHERE first_issue IS NOT NULL GROUP BY part_id, period`
    )
    .all(...values);
  const histories = new Map<string, History>();
  for (const row of rows) {
    const id = String(row.part_id);
    const history = histories.get(id) ?? {
      periods: new Map(),
      wholeUnits: true,
    };
    history.periods.set(Number(row.period), {
      quantity: Number(row.quantity),
      value: Number(row.value),
    });
    history.wholeUnits &&= Number(row.whole) === 1;
    histories.set(id, history);
  }
  return histories;
}

type Analysis = Omit<PartOptimisation, 'rank' | 'abc'>;

/**
 * One part's demand and recommendation. Its history covers the whole periods since it
 * was created, so a new part's months before it existed do not read as months without
 * demand. Depends only on the part, its history and the parameters, so an apply works
 * out exactly what the report showed.
 */
function analysePart(
  part: Part,
  history: History | undefined,
  parameters: Omit<OptimisationParameters, 'until'>,
  window: Window
): Analysis {
  const periodDays = DEMAND_PERIODS[parameters.period].days;
  const observed = Math.max(
    0,
    Math.min(
      parameters.periods,
      Math.floor((window.until - Date.parse(part.createdAt)) / window.length)
    )
  );
  const values = Array.from(
    { length: observed },
    (_, index) => history?.periods.get(observed - 1 - index)?.quantity ?? 0
  );
  let consumed = 0;
  for (const [period, use] of history?.periods ?? [])
    if (period < observed) consumed += use.value;
  const summary = summariseDemand(values);
  const yearFactor = YEAR_DAYS / periodDays;
  const wholeUnits = history?.wholeUnits ?? true;
  const status: OptimisationStatus =
    observed < MINIMUM_PERIODS
      ? 'short-history'
      : summary.total > 0
        ? 'recommended'
        : 'no-demand';
  const current = {
    reorderPoint: part.reorderPoint,
    reorderQuantity: part.reorderQuantity,
    serviceLevel: null as number | null,
    reorderNeeded: part.reorderNeeded,
  };
  const base = {
    partId: part.id,
    sku: part.sku,
    name: part.name,
    unit: part.unit,
    unitCost: part.unitCost,
    version: part.version,
    onHand: part.onHand,
    onOrder: part.onOrder,
    demand: {
      periods: observed,
      values: values.map((value) => significant(value)),
      mean: significant(summary.mean),
      standardDeviation: significant(summary.standardDeviation),
      coefficientOfVariation:
        summary.coefficientOfVariation === null
          ? null
          : significant(summary.coefficientOfVariation),
      annual: significant(summary.mean * yearFactor),
      annualUsageValue: observed
        ? money((consumed / observed) * yearFactor)
        : 0,
      wholeUnits,
    },
  };
  if (status !== 'recommended')
    return {
      ...base,
      xyz: null,
      status,
      note:
        status === 'short-history'
          ? `${part.sku} has ${plural(observed, 'whole ' + parameters.period)} of history since it was created; a recommendation needs at least ${MINIMUM_PERIODS}.`
          : `${part.sku} had no demand in the ${plural(observed, parameters.period)} analysed. Keep its settings if it is an insurance spare, or review whether it is still needed.`,
      leadTimeDemand: null,
      current,
      recommended: null,
      changes: false,
    };
  const policy = stockPolicy({
    demand: values,
    periodDays,
    leadTimeDays: parameters.leadTimeDays,
    serviceLevel: parameters.serviceLevel,
    wholeUnits,
    orderingCost: parameters.orderingCost,
    holdingCost: parameters.holdingRate * part.unitCost,
  });
  const reorderQuantity = policy.orderQuantity;
  const changes =
    policy.reorderPoint !== part.reorderPoint ||
    (reorderQuantity !== null && reorderQuantity !== part.reorderQuantity);
  return {
    ...base,
    xyz: xyzClass(summary.coefficientOfVariation!),
    status,
    note: null,
    leadTimeDemand: {
      model: policy.leadTime.model,
      mean: significant(policy.leadTime.mean),
      standardDeviation: significant(policy.leadTime.standardDeviation),
    },
    current: {
      ...current,
      serviceLevel:
        part.reorderPoint > 0
          ? significant(
              cycleServiceLevel(policy.leadTime, part.reorderPoint, wholeUnits),
              4
            )
          : null,
    },
    recommended: {
      reorderPoint: policy.reorderPoint,
      safetyStock: significant(policy.safetyStock),
      reorderQuantity,
      serviceLevel: significant(policy.serviceLevel, 4),
      ...reorderState({
        ...part,
        reorderPoint: policy.reorderPoint,
        reorderQuantity: reorderQuantity ?? part.reorderQuantity,
      }),
    },
    changes,
  };
}

function summarise(items: PartOptimisation[]): StockOptimisation['summary'] {
  const classes = {
    A: { parts: 0, annualUsageValue: 0 },
    B: { parts: 0, annualUsageValue: 0 },
    C: { parts: 0, annualUsageValue: 0 },
  };
  const matrix = Object.fromEntries(
    (['A', 'B', 'C'] as const).flatMap((abc) =>
      (['X', 'Y', 'Z'] as const).map((xyz) => [abc + xyz, 0])
    )
  ) as StockOptimisation['summary']['matrix'];
  let annualUsageValue = 0;
  for (const item of items) {
    classes[item.abc].parts += 1;
    classes[item.abc].annualUsageValue += item.demand.annualUsageValue;
    annualUsageValue += item.demand.annualUsageValue;
    if (item.xyz) matrix[`${item.abc}${item.xyz}`] += 1;
  }
  for (const totals of Object.values(classes))
    totals.annualUsageValue = money(totals.annualUsageValue);
  const count = (test: (item: PartOptimisation) => boolean) =>
    items.filter(test).length;
  return {
    parts: items.length,
    recommended: count((item) => item.status === 'recommended'),
    noDemand: count((item) => item.status === 'no-demand'),
    shortHistory: count((item) => item.status === 'short-history'),
    changes: count((item) => item.changes),
    annualUsageValue: money(annualUsageValue),
    classes,
    matrix,
    reorderNeeded: {
      current: count((item) => item.current.reorderNeeded),
      recommended: count(
        (item) => (item.recommended ?? item.current).reorderNeeded === true
      ),
    },
  };
}

/**
 * Stock optimisation of every active part from its demand in the stock ledger over whole
 * weeks or months ending at `until`: demand per period with its mean and variability, ABC
 * classes by annual usage value and XYZ classes by variability, and a recommended
 * reorder point and economic order quantity beside the current settings. Parts are
 * ranked by annual usage value; the page and the class and change filters apply to
 * that ranking, while the summary covers every active part. At most the account's 5,000
 * parts and 200,000 ledger movements are read.
 */
export function stockOptimisation(
  db: DatabaseSync,
  userId: string,
  filters: Filters,
  now = Date.now()
): StockOptimisation {
  const window = optimisationWindow(filters, now);
  const parameters: OptimisationParameters = {
    period: filters.period,
    periods: filters.periods,
    until: new Date(window.until).toISOString(),
    leadTimeDays: filters.leadTimeDays,
    serviceLevel: filters.serviceLevel,
    orderingCost: filters.orderingCost,
    holdingRate: filters.holdingRate,
  };
  const histories = demandHistory(db, userId, window);
  const analysed = activeParts(db, userId)
    .map((part) =>
      analysePart(part, histories.get(part.id), parameters, window)
    )
    .sort((a, b) => b.demand.annualUsageValue - a.demand.annualUsageValue);
  const classes = abcClasses(
    analysed.map((item) => item.demand.annualUsageValue)
  );
  const items = analysed.map((item, index) => ({
    ...item,
    rank: index + 1,
    abc: classes[index],
  }));
  const chosen = items.filter(
    (item) =>
      (!filters.abc || item.abc === filters.abc) &&
      (!filters.xyz || item.xyz === filters.xyz) &&
      (!filters.changed || item.changes === (filters.changed === 'true'))
  );
  return {
    parameters,
    window: {
      since: new Date(window.since).toISOString(),
      until: parameters.until,
      periodDays: DEMAND_PERIODS[filters.period].days,
    },
    summary: summarise(items),
    items: chosen.slice(filters.offset, filters.offset + filters.limit),
    total: chosen.length,
    limit: filters.limit,
    offset: filters.offset,
  };
}
