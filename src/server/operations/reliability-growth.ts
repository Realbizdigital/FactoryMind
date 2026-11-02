import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  analyzeGrowth,
  expectedFailures,
  failureIntensity,
  fleetTimeline,
  MINIMUM_FAILURES,
  type GrowthAnalysis,
  type GrowthTrend,
  type PowerLawFit,
} from '@/lib/reliability-growth';
import { PLAUSIBLE_SHAPE } from '@/lib/weibull';
import type { growthFiltersSchema } from '../contracts';
import {
  analysisWindow,
  LONGEST_WINDOW_DAYS,
  traceServiceLives,
} from './service-lives';

const HOUR = 3600000;
export const GROWTH_PLOT_POINTS = 200;
/** Points along each fitted curve on the cumulative plot. */
const CURVE_POINTS = 24;

export type GrowthSegment = {
  fromHours: number;
  toHours: number;
  failures: number;
  beta: number;
  lambda: number;
  betaLower: number;
  betaUpper: number;
  trend: GrowthTrend;
};
type PlotPoint = { hours: number; failures: number };
export type GrowthReport = {
  scope: {
    assetId: string | null;
    equipmentType: string | null;
    problemCode: string | null;
    assets: number;
  };
  window: { since: string; until: string };
  data: {
    failures: number;
    /** Orders with no service of their own, as in the Weibull analysis. */
    excluded: number;
    ordersRead: number;
    truncated: boolean;
    /** Service hours summed over the assets in scope: the time axis, ending at T. */
    operatingHours: number;
    /** Assets in scope that are not retired, which keep adding operating hours. */
    assetsInService: number;
  };
  status: GrowthAnalysis['status'];
  confidence: number;
  fit: {
    beta: number;
    betaUnbiased: number;
    lambda: number;
    betaLower: number;
    betaUpper: number;
    trend: GrowthTrend;
  } | null;
  goodnessOfFit: {
    statistic: number;
    criticalValue: number;
    significance: number;
    rejected: boolean;
  } | null;
  changePoint: {
    operatingHours: number;
    /** When the last failure before the change was reported. */
    at: string;
    likelihoodRatio: number;
    segments: [GrowthSegment, GrowthSegment];
  } | null;
  current: {
    basis: 'whole-history' | 'latest-segment';
    /** Instantaneous MTBF at the end of the history, 1 / (λβT^(β-1)). */
    mtbfHours: number;
    /** Operating hours per failure over the whole history, T / n. */
    cumulativeMtbfHours: number;
  } | null;
  projection: {
    days: number;
    operatingHours: number;
    expectedFailures: number;
  } | null;
  interpretation: string;
  plot: {
    /** Cumulative failures against operating hours, for log-log axes. */
    points: PlotPoint[];
    truncated: boolean;
    /** The whole-history fit, then the two segments when the history splits. */
    curves: PlotPoint[][];
  };
};

type Filters = z.infer<typeof growthFiltersSchema>;
type Fitted = Extract<GrowthAnalysis, { status: 'fitted' }>;

const significant = (value: number, digits = 6) =>
  Number(value.toPrecision(digits));
const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;
const plural = (count: number, word: string) =>
  `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;
const figure = (value: number) =>
  significant(value, 3).toLocaleString('en', { maximumSignificantDigits: 3 });
const percent = (fraction: number) => `${round(fraction * 100, 0)}%`;

/** At most `limit` points spread evenly over the plot, keeping both ends. */
function thin<T>(points: T[], limit: number) {
  if (points.length <= limit) return points;
  return Array.from(
    { length: limit },
    (_, index) =>
      points[Math.round((index * (points.length - 1)) / (limit - 1))]
  );
}

/** Expected cumulative failures along a fit, at log-spaced hours from `from` to its end. */
function curve(fit: PowerLawFit, from: number, offset: number): PlotPoint[] {
  return Array.from({ length: CURVE_POINTS }, (_, index) => {
    const hours = from * (fit.end / from) ** (index / (CURVE_POINTS - 1));
    return {
      hours: significant(hours),
      failures: significant(
        offset + expectedFailures(fit, fit.start, hours),
        4
      ),
    };
  });
}

function segment(fit: PowerLawFit): GrowthSegment {
  return {
    fromHours: significant(fit.start),
    toHours: significant(fit.end),
    failures: fit.failures,
    beta: significant(fit.beta),
    lambda: significant(fit.lambda),
    betaLower: significant(fit.betaLower),
    betaUpper: significant(fit.betaUpper),
    trend: fit.trend,
  };
}

const trendText: Record<GrowthTrend, string> = {
  improving:
    'is below 1: failures are becoming rarer as operating hours build up (reliability growth).',
  steady:
    'is close to 1: failures arrive at a steady rate, neither rarer nor more frequent over time.',
  deteriorating:
    'is above 1: failures are becoming more frequent as operating hours build up. Look for wear-out, ageing equipment or changes in how the assets are run or maintained.',
};
const segmentTrend: Record<GrowthTrend, string> = {
  improving: 'failures are becoming rarer',
  steady: 'failures arrive at a steady rate',
  deteriorating: 'failures are becoming more frequent',
};

const insufficientText: Record<
  Extract<GrowthAnalysis, { status: 'insufficient-data' }>['reason'],
  (failures: number) => string
> = {
  'too-few-failures': (failures) =>
    `${plural(failures, 'failure')} found; a reliability growth fit needs at least ${MINIMUM_FAILURES}. Close corrective work orders against their assets, widen the window, or analyse an equipment type or the whole workspace.`,
  'no-spread': (failures) =>
    `The ${failures} failures crowd into the very end of the operating history, so β would be above ${PLAUSIBLE_SHAPE.maximum}: a burst of failures, not a trend. Check whether one event was recorded as several failures, or wait for more operating history.`,
  'implausible-shape': (failures) =>
    `The ${failures} failures crowd into the very start of the operating history, so β would be below ${PLAUSIBLE_SHAPE.minimum}: a burst at commissioning, not a trend. Start the window after it.`,
};

const interval = (fit: PowerLawFit, confidence: number) =>
  `β ${figure(fit.beta)} (${percent(confidence)} interval ${figure(fit.betaLower)}-${figure(fit.betaUpper)})`;

function interpret(
  analysis: Fitted,
  confidence: number,
  current: NonNullable<GrowthReport['current']>,
  projection: NonNullable<GrowthReport['projection']>,
  changeAt: string | null
) {
  const { fit, goodnessOfFit, changePoint } = analysis;
  const parts = [`${interval(fit, confidence)} ${trendText[fit.trend]}`];
  if (changePoint) {
    const [before, after] = changePoint.segments;
    parts.push(
      `The history splits at ${figure(changePoint.time)} operating hours, after the failure reported ${changeAt}: β ${figure(before.beta)} before, and ${interval(after, confidence)} after, where ${segmentTrend[after.trend]}. The current rate and the projection come from the later stretch.`
    );
  }
  parts.push(
    `At the current rate there is one failure every ${figure(current.mtbfHours)} operating hours (instantaneous MTBF), against ${figure(current.cumulativeMtbfHours)} on average over the history.`
  );
  parts.push(
    projection.operatingHours > 0
      ? `About ${figure(projection.expectedFailures)} failures are expected in the next ${plural(projection.days, 'day')}.`
      : 'No asset in scope is in service, so no failures are projected.'
  );
  if (goodnessOfFit.rejected)
    parts.push(
      `The Cramér-von Mises test rejects a single power law (${figure(goodnessOfFit.statistic)} above ${goodnessOfFit.criticalValue.toFixed(3)} at ${percent(goodnessOfFit.significance)} significance): the cumulative plot bends, so read the trend with care${changePoint ? ' and rely on the segments' : ''}.`
    );
  return parts.join(' ');
}

/**
 * Crow-AMSAA reliability growth of one asset, every asset of one equipment type or the
 * whole workspace, from completed work orders in a window (default the last ten years,
 * the longest allowed, so the whole recorded history). Failures and stretches of service
 * are traced exactly as in the Weibull analysis; the service of all assets in scope is
 * summed on one operating-time axis, so an asset joining the fleet is not mistaken for a
 * rise in failures. The current rate and projection come from the later segment when
 * the history splits at a change point.
 */
export function reliabilityGrowth(
  db: DatabaseSync,
  userId: string,
  filters: Filters,
  now = Date.now()
): GrowthReport {
  const window = analysisWindow(filters, now, LONGEST_WINDOW_DAYS);
  const history = traceServiceLives(
    db,
    userId,
    filters,
    filters.problemCode,
    window
  );
  const timeline = fleetTimeline(history.lives);
  const end = timeline.total / HOUR;
  const times = timeline.failures.map((failure) => failure.time / HOUR);
  const analysis = analyzeGrowth(times, end, filters.confidence);
  const assetsInService = history.assets.filter(
    (asset) => asset.status !== 'retired'
  ).length;
  const points = times.map((hours, index) => ({
    hours: significant(hours),
    failures: index + 1,
  }));
  const report = {
    scope: {
      assetId: filters.assetId ?? null,
      equipmentType: filters.equipmentType ?? null,
      problemCode: filters.problemCode ?? null,
      assets: history.assets.length,
    },
    window: {
      since: new Date(history.start).toISOString(),
      until: new Date(window.until).toISOString(),
    },
    data: {
      failures: analysis.failures,
      excluded: history.lives.filter((life) => !(life.end > life.start)).length,
      ordersRead: history.ordersRead,
      truncated: history.truncated,
      operatingHours: significant(end),
      assetsInService,
    },
    status: analysis.status,
    confidence: filters.confidence,
  };
  const plot = {
    points: thin(points, GROWTH_PLOT_POINTS),
    truncated: points.length > GROWTH_PLOT_POINTS,
  };
  if (analysis.status === 'insufficient-data')
    return {
      ...report,
      fit: null,
      goodnessOfFit: null,
      changePoint: null,
      current: null,
      projection: null,
      interpretation: insufficientText[analysis.reason](analysis.failures),
      plot: { ...plot, curves: [] },
    };
  const { fit, goodnessOfFit, changePoint } = analysis;
  const latest = changePoint?.segments[1] ?? fit;
  const current: NonNullable<GrowthReport['current']> = {
    basis: changePoint ? 'latest-segment' : 'whole-history',
    mtbfHours: significant(1 / failureIntensity(latest)),
    cumulativeMtbfHours: significant(end / analysis.failures),
  };
  const horizonHours = assetsInService * filters.horizonDays * 24;
  const projection = {
    days: filters.horizonDays,
    operatingHours: horizonHours,
    expectedFailures: round(
      expectedFailures(latest, end, end + horizonHours),
      3
    ),
  };
  const changeAt = changePoint
    ? new Date(timeline.failures[changePoint.index - 1].at).toISOString()
    : null;
  return {
    ...report,
    fit: {
      beta: significant(fit.beta),
      betaUnbiased: significant(fit.betaUnbiased),
      lambda: significant(fit.lambda),
      betaLower: significant(fit.betaLower),
      betaUpper: significant(fit.betaUpper),
      trend: fit.trend,
    },
    goodnessOfFit: {
      statistic: significant(goodnessOfFit.statistic),
      criticalValue: significant(goodnessOfFit.criticalValue),
      significance: goodnessOfFit.significance,
      rejected: goodnessOfFit.rejected,
    },
    changePoint: changePoint && {
      operatingHours: significant(changePoint.time),
      at: changeAt!,
      likelihoodRatio: significant(changePoint.likelihoodRatio),
      segments: [
        segment(changePoint.segments[0]),
        segment(changePoint.segments[1]),
      ],
    },
    current,
    projection,
    interpretation: interpret(
      analysis,
      filters.confidence,
      current,
      projection,
      changeAt?.slice(0, 10) ?? null
    ),
    plot: {
      ...plot,
      curves: [
        curve(fit, times[0], 0),
        ...(changePoint
          ? [
              curve(changePoint.segments[0], times[0], 0),
              curve(
                changePoint.segments[1],
                changePoint.time,
                changePoint.index
              ),
            ]
          : []),
      ],
    },
  };
}
