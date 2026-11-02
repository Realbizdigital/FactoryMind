import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  analyzeLife,
  LIKELIHOOD_MINIMUM_FAILURES,
  optimalReplacement,
  PLAUSIBLE_SHAPE,
  reliability,
  type FailurePattern,
  type FitMethod,
  type LifeAnalysis,
  type LifeObservation,
  type ReplacementPlan,
} from '@/lib/weibull';
import type { weibullFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { getAsset } from './assets';

const HOUR = 3600000;
const DAY = 86400000;
/** Completed orders read at most; older ones are left out and flagged. */
export const WEIBULL_ORDER_LIMIT = 20000;
export const WEIBULL_PLOT_POINTS = 200;
/** One week, 30 days, 90 days and a year of operation. */
export const DEFAULT_SURVIVAL_AGES = [168, 720, 2160, 8760];
/** Replacement intervals shorter than this are not a workable schedule. */
export const SHORTEST_INTERVAL_HOURS = 1;

export type WeibullReport = {
  scope: {
    assetId: string | null;
    equipmentType: string | null;
    problemCode: string | null;
    assets: number;
  };
  window: { since: string; until: string };
  data: {
    failures: number;
    suspensions: number;
    /** Lives of no length: orders overlapping an unfinished one or reported before the window. */
    excluded: number;
    ordersRead: number;
    truncated: boolean;
  };
  status: LifeAnalysis['status'];
  regression: { beta: number; eta: number; rSquared: number } | null;
  likelihood: { beta: number; eta: number; logLikelihood: number } | null;
  headline: { method: FitMethod; beta: number; eta: number } | null;
  derived: {
    mttfHours: number;
    b10Hours: number;
    survival: { hours: number; percent: number }[];
  } | null;
  pattern: FailurePattern | null;
  interpretation: string;
  interval: ReplacementAdvice | null;
  plot: {
    points: { hours: number; unreliability: number }[];
    truncated: boolean;
  };
};

export type ReplacementAdvice = { runToFailureCostRate: number } & (
  | {
      recommended: true;
      reason: null;
      hours: number;
      days: number;
      costRate: number;
      savingPercent: number;
    }
  | {
      recommended: false;
      reason: string;
      hours: null;
      days: null;
      costRate: null;
      savingPercent: null;
    }
);

type Filters = z.infer<typeof weibullFiltersSchema>;
type Scope = { column: 'id' | 'equipment_type'; value: string };
export type ServiceAsset = { id: string; status: string; createdAt: number };
export type LifeEvent = { stop: number; restart: number; failed: boolean };
/**
 * A completed work order's row, of which `maintenance_type`, `problem_code`,
 * `created_at`, `started_at` and `completed_at` place it in an asset's life.
 */
export type LifeOrder = Record<string, unknown>;

const significant = (value: number, digits = 6) =>
  Number(value.toPrecision(digits));
const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** Assets in scope that were registered by the end of the window. */
function scopeAssets(
  db: DatabaseSync,
  userId: string,
  scope: Scope,
  last: string
): ServiceAsset[] {
  return db
    .prepare(
      `SELECT id, status, created_at FROM assets WHERE user_id = ? AND ${scope.column} = ? AND created_at <= ?`
    )
    .all(userId, scope.value, last)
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
 * problem code, failures of other modes end lives as suspensions.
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
  scope: Scope,
  problemCode: string | undefined,
  first: string,
  last: string
) {
  const rows = db
    .prepare(
      `SELECT id, asset_id, maintenance_type, problem_code, created_at, started_at, completed_at FROM work_orders
       WHERE user_id = ? AND status = 'completed' AND completed_at >= ? AND completed_at <= ?
         AND (maintenance_type IN ('corrective','preventive') OR problem_code IS NOT NULL)
         AND asset_id IN (SELECT id FROM assets WHERE user_id = ? AND ${scope.column} = ? AND created_at <= ?)
       ORDER BY completed_at DESC, id DESC LIMIT ?`
    )
    .all(
      userId,
      first,
      last,
      userId,
      scope.value,
      last,
      WEIBULL_ORDER_LIMIT + 1
    );
  const truncated = rows.length > WEIBULL_ORDER_LIMIT;
  const read = rows.slice(0, WEIBULL_ORDER_LIMIT);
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
 * Lives in hours. Like MTBF, they assume an asset runs throughout its time in service;
 * they are not measured runtime. Each asset starts at the later of the window start and
 * its registration, every event renews it as good as new when its order completes, and
 * the time from the last renewal to the window end is a suspension unless the asset was
 * retired, since its retirement date is not recorded.
 */
export function serviceLives(
  assets: ServiceAsset[],
  events: Map<string, LifeEvent[]>,
  start: number,
  until: number
) {
  const observations: LifeObservation[] = [];
  for (const asset of assets) {
    let renewed = Math.max(start, asset.createdAt);
    const ordered = (events.get(asset.id) ?? []).sort(
      (a, b) => a.stop - b.stop || a.restart - b.restart
    );
    for (const event of ordered) {
      observations.push({
        time: (event.stop - renewed) / HOUR,
        failed: event.failed,
      });
      renewed = Math.max(renewed, event.restart);
    }
    if (asset.status !== 'retired' && until > renewed)
      observations.push({ time: (until - renewed) / HOUR, failed: false });
  }
  return observations;
}

const patternText: Record<FailurePattern, (beta: string) => string> = {
  'infant-mortality': (beta) =>
    `β ${beta} is below 1: the failure rate falls with age (infant mortality). Failures cluster soon after installation or repair, so replacing on a schedule would add failures rather than prevent them. Look at installation, start-up, part quality and maintenance workmanship.`,
  random: (beta) =>
    `β ${beta} is close to 1: failures arrive at a steady rate whatever the age (random failures). Replacing on a schedule does not lower the failure rate; prefer condition monitoring, or run to failure with spares at hand.`,
  'wear-out': (beta) =>
    `β ${beta} is above 1: the failure rate rises with age (wear-out), so replacing before failure can pay off.`,
};

const insufficientText: Record<
  Extract<LifeAnalysis, { status: 'insufficient-data' }>['reason'],
  (failures: number) => string
> = {
  'too-few-failures': (failures) =>
    `${plural(failures, 'failure')} with a measurable life found; a Weibull fit needs at least 3. Close corrective work orders against their asset (with a problem code to study one failure mode), widen the window or pool the equipment type.`,
  'no-spread': (failures) =>
    `The ${failures} failures came after the same, or almost the same, time in service, so the spread of lives cannot be estimated: the shape β would be above ${PLAUSIBLE_SHAPE.maximum}, steeper than any real wear-out. This usually means one event was recorded as several failures; check for orders that were reported or completed together.`,
  'implausible-shape': (failures) =>
    `The lives of the ${failures} failures spread over so many orders of magnitude that the shape β would be below ${PLAUSIBLE_SHAPE.minimum}, which no single failure mode produces. The data probably mixes failure modes or unlike assets, or holds mistyped dates; analyse one problem code or one asset at a time.`,
};

function methodText(analysis: Extract<LifeAnalysis, { status: 'fitted' }>) {
  if (analysis.method === 'maximum-likelihood')
    return `Estimated by maximum likelihood from ${analysis.failures} failures.`;
  return analysis.failures < LIKELIHOOD_MINIMUM_FAILURES
    ? `Estimated by median-rank regression, the better estimator below ${LIKELIHOOD_MINIMUM_FAILURES} failures.`
    : `Estimated by median-rank regression: maximum likelihood found no shape for these ${analysis.failures} failures.`;
}

function interpret(analysis: LifeAnalysis) {
  if (analysis.status === 'insufficient-data')
    return insufficientText[analysis.reason](analysis.failures);
  const parts = [
    patternText[analysis.pattern](significant(analysis.beta, 3).toString()),
  ];
  if (analysis.pattern === 'wear-out')
    parts.push(
      `One item in ten fails by ${significant(analysis.b10, 3).toLocaleString('en')} hours (B10 life).`
    );
  parts.push(methodText(analysis));
  if (analysis.regression.rSquared < 0.9)
    parts.push(
      `The probability plot is not a straight line (R² ${analysis.regression.rSquared.toFixed(2)}): the data may mix failure modes or unlike assets, so analyse one problem code or one asset at a time.`
    );
  return parts.join(' ');
}

const intervalReasons: Record<
  Extract<ReplacementPlan, { recommended: false }>['reason'],
  string
> = {
  'no-wear-out':
    'Replacing on age pays only for wear-out (β above 1.05): otherwise a new item is no less likely to fail than the old one.',
  'failure-not-costlier':
    'A failure costs no more than a planned replacement, so running to failure is cheapest.',
  'no-saving':
    'Replacing on age would save less than 1% over running to failure.',
  'too-short': `The cheapest replacement age is under ${plural(SHORTEST_INTERVAL_HOURS, 'hour')} in service, which no schedule can follow. Check the two costs: a failure that much dearer than a planned replacement calls for redundancy or condition monitoring instead.`,
};

function describeInterval(plan: ReplacementPlan): ReplacementAdvice {
  const runToFailureCostRate = significant(plan.runToFailureCostRate);
  if (!plan.recommended)
    return {
      recommended: false,
      reason: intervalReasons[plan.reason],
      hours: null,
      days: null,
      costRate: null,
      runToFailureCostRate,
      savingPercent: null,
    };
  return {
    recommended: true,
    reason: null,
    hours: round(plan.interval),
    days: round(plan.interval / 24),
    costRate: significant(plan.costRate),
    runToFailureCostRate,
    savingPercent: round(plan.savingPercent, 1),
  };
}

/** At most `limit` points spread evenly over the plot, keeping both ends. */
function thin<T>(points: T[], limit: number) {
  if (points.length <= limit) return points;
  return Array.from(
    { length: limit },
    (_, index) =>
      points[Math.round((index * (points.length - 1)) / (limit - 1))]
  );
}

/**
 * Weibull life analysis of one asset, or of every asset of one equipment type pooled as
 * identical items, from completed work orders in a window (default the last three years,
 * at most ten). Time to failure is the time since the previous renewal: failure
 * repairs and preventive replacements both restore an item as good as new. With a
 * problem code, failures of other modes end lives as suspensions (competing risks).
 * With both costs, it also recommends the age-replacement interval of least cost.
 */
export function weibullAnalysis(
  db: DatabaseSync,
  userId: string,
  filters: Filters,
  now = Date.now()
): WeibullReport {
  const until = filters.until ? Date.parse(filters.until) : now;
  const since = filters.since ? Date.parse(filters.since) : until - 1096 * DAY;
  if (since >= until || until - since > 3653 * DAY || until > now + 300000)
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      'Choose an ordered time range of up to ten years, ending no more than five minutes in the future.'
    );
  // A missing or foreign asset is 404 rather than an empty analysis.
  if (filters.assetId) getAsset(db, userId, filters.assetId);
  const scope: Scope = filters.assetId
    ? { column: 'id', value: filters.assetId }
    : { column: 'equipment_type', value: filters.equipmentType! };
  const first = new Date(since).toISOString();
  const last = new Date(until).toISOString();
  const assets = scopeAssets(db, userId, scope, last);
  const extracted = lifeEvents(
    db,
    userId,
    scope,
    filters.problemCode,
    first,
    last
  );
  const analysis = analyzeLife(
    serviceLives(assets, extracted.events, extracted.start, until)
  );
  const fitted = analysis.status === 'fitted' ? analysis : null;
  const costs =
    filters.preventiveCost !== undefined && filters.correctiveCost !== undefined
      ? {
          preventive: filters.preventiveCost,
          corrective: filters.correctiveCost,
        }
      : null;
  const points = fitted?.regression.points ?? [];
  return {
    scope: {
      assetId: filters.assetId ?? null,
      equipmentType: filters.equipmentType ?? null,
      problemCode: filters.problemCode ?? null,
      assets: assets.length,
    },
    window: { since: new Date(extracted.start).toISOString(), until: last },
    data: {
      failures: analysis.failures,
      suspensions: analysis.suspensions,
      excluded: analysis.excluded,
      ordersRead: extracted.ordersRead,
      truncated: extracted.truncated,
    },
    status: analysis.status,
    regression: fitted && {
      beta: significant(fitted.regression.beta),
      eta: significant(fitted.regression.eta),
      rSquared: round(fitted.regression.rSquared, 4),
    },
    likelihood: fitted?.likelihood
      ? {
          beta: significant(fitted.likelihood.beta),
          eta: significant(fitted.likelihood.eta),
          logLikelihood: significant(fitted.likelihood.logLikelihood),
        }
      : null,
    headline: fitted && {
      method: fitted.method,
      beta: significant(fitted.beta),
      eta: significant(fitted.eta),
    },
    derived: fitted && {
      mttfHours: significant(fitted.mttf),
      b10Hours: significant(fitted.b10),
      survival: (filters.ages ?? DEFAULT_SURVIVAL_AGES).map((hours) => ({
        hours,
        percent: round(reliability(fitted.beta, fitted.eta, hours) * 100),
      })),
    },
    pattern: fitted?.pattern ?? null,
    interpretation: interpret(analysis),
    interval:
      fitted && costs
        ? describeInterval(
            optimalReplacement(
              fitted.beta,
              fitted.eta,
              costs,
              SHORTEST_INTERVAL_HOURS
            )
          )
        : null,
    plot: {
      points: thin(points, WEIBULL_PLOT_POINTS).map((point) => ({
        hours: significant(point.time),
        unreliability: round(point.unreliability, 6),
      })),
      truncated: points.length > WEIBULL_PLOT_POINTS,
    },
  };
}
