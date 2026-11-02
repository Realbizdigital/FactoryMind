import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import {
  cycleServiceLevel,
  DEMAND_PERIODS,
  MINIMUM_PERIODS,
  stockPolicy,
  summariseDemand,
  xyzClass,
  YEAR_DAYS,
  type DemandPeriod,
} from '@/lib/stock-optimisation';
import type { optimisationFiltersSchema } from '../../contracts';
import { ApiError } from '../../errors';
import { reorderState, type Part } from '../inventory';
import type {
  OptimisationParameters,
  OptimisationStatus,
  PartOptimisation,
  StockOptimisation,
} from './types';

const DAY = 86400000;

export type Filters = z.infer<typeof optimisationFiltersSchema>;
type Window = { since: number; until: number; length: number };
type History = {
  /** Net quantity and value by period, numbered back from the end: 0 is the latest. */
  periods: Map<number, { quantity: number; value: number }>;
  wholeUnits: boolean;
};

const significant = (value: number, digits = 6) =>
  Number(value.toPrecision(digits));
export const round = (value: number) => significant(value);
const money = (value: number) => Math.round(value * 100) / 100;
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** Whole periods ending at `until`, which may lie at most five minutes ahead. */
export function optimisationWindow(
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
export function demandHistory(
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
export function analysePart(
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
      values,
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

export function summarise(
  items: PartOptimisation[]
): StockOptimisation['summary'] {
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
