import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import {
  analyseEnergy,
  DAY_MS,
  MAXIMUM_GAP_HOURS,
  meterEnergy,
  MINIMUM_BASELINE_DAYS,
  spreadOverDays,
  type BaselineTotals,
  type DayInput,
  type DayResult,
  type EnergyAnalysis,
  type EnergyMeasure,
  type MeterReading,
  type ReportingTotals,
  type WeekResult,
} from '@/lib/energy-performance';
import { MAXIMUM_RUN_MINUTES } from '@/lib/oee';
import type { Coefficient } from '@/lib/regression';
import type { energyFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { consumeLimits } from '../rate-limit';
import { getAsset, type Asset } from './assets';

/** Lengths of the periods in days, with the defaults: eight weeks of baseline, four reported. */
export const BASELINE_DAYS = {
  minimum: MINIMUM_BASELINE_DAYS,
  maximum: 366,
  default: 56,
};
export const REPORTING_DAYS = { minimum: 1, maximum: 366, default: 28 };
/** From the baseline start to the reporting end, so the days read stay bounded. */
export const ENERGY_SPAN_DAYS = 732;
/**
 * At the account limits an analysis reads 100,000 telemetry samples and 20,000 runs,
 * about half a second, most of it parsing the samples' readings, so each caller (an API
 * token, or a signed-in person in any workspace) runs at most 20 a minute, apart from the
 * API's per-request limit. Nothing is stored, so callers never share a budget.
 */
export const ENERGY_RATE = { maximum: 20, windowMs: 60000 };

type Filters = z.infer<typeof energyFiltersSchema>;
type Range = { start: string; end: string; days: number };
export type EnergyDay = DayResult & {
  /** The share of the day covered by readings on every asset; 1 when measured. */
  coverage: number;
};
export type EnergyPerformance = {
  parameters: {
    assetIds: string[];
    outputAssetIds: string[];
    metric: string;
    measure: EnergyMeasure;
    confidence: number;
    baseline: Range;
    reporting: Range;
  };
  data: {
    /** The energy boundary: how each asset's readings of the metric were used. */
    assets: {
      assetId: string;
      name: string;
      readings: number;
      resets: number;
      gaps: number;
    }[];
    /** The assets whose good units count as output, with the runs read. */
    output: { assetId: string; name: string; runs: number }[];
    maximumGapHours: number;
  };
  status: EnergyAnalysis['status'];
  reason: EnergyAnalysis['reason'];
  model: {
    days: number;
    degreesOfFreedom: number;
    /** b₀: the energy of a day without production, its base load. */
    intercept: Coefficient;
    /** b₁: the energy of one more good unit. */
    slope: Coefficient;
    rSquared: number;
    residualStandardError: number;
    production: { minimum: number; maximum: number; mean: number };
  } | null;
  baseline: BaselineTotals;
  reporting: ReportingTotals;
  daily: EnergyDay[];
  weekly: WeekResult[];
  interpretation: string;
};

/** Energy to the thousandth (Wh for kWh), without a negative zero. */
const energy = (value: number) => Math.round(value * 1000) / 1000 || 0;
const nullableEnergy = (value: number | null) =>
  value === null ? null : energy(value);
const significant = (value: number, digits = 6) =>
  Number(value.toPrecision(digits));
const ratio = (value: number | null) =>
  value === null ? null : significant(value);
const figure = (value: number) =>
  value.toLocaleString('en', { maximumSignificantDigits: 4 });
const plural = (count: number, word: string) =>
  `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;
const names = (assets: { name: string }[]) =>
  assets.map((asset) => asset.name).join(', ');
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const midnightOf = (date: string) => Date.parse(date + 'T00:00:00.000Z');
const daysBetween = (start: string, end: string) =>
  (midnightOf(end) - midnightOf(start)) / DAY_MS + 1;
const shift = (date: string, days: number) =>
  dayOf(midnightOf(date) + days * DAY_MS);

/**
 * The baseline and reporting periods as inclusive UTC days. Each missing end is filled in
 * from the next one: the reporting period ends yesterday, the last whole day, and lasts
 * four weeks, and the baseline is the eight weeks before it.
 */
function energyPeriods(filters: Filters, now: number) {
  const today = dayOf(now);
  const reportingEnd = filters.reportingEnd ?? shift(today, -1);
  const reportingStart =
    filters.reportingStart ?? shift(reportingEnd, 1 - REPORTING_DAYS.default);
  const baselineEnd = filters.baselineEnd ?? shift(reportingStart, -1);
  const baselineStart =
    filters.baselineStart ?? shift(baselineEnd, 1 - BASELINE_DAYS.default);
  const baseline = {
    start: baselineStart,
    end: baselineEnd,
    days: daysBetween(baselineStart, baselineEnd),
  };
  const reporting = {
    start: reportingStart,
    end: reportingEnd,
    days: daysBetween(reportingStart, reportingEnd),
  };
  if (
    reportingEnd > today ||
    baseline.days < BASELINE_DAYS.minimum ||
    baseline.days > BASELINE_DAYS.maximum ||
    reporting.days < REPORTING_DAYS.minimum ||
    reporting.days > REPORTING_DAYS.maximum ||
    baselineEnd >= reportingStart ||
    daysBetween(baselineStart, reportingEnd) > ENERGY_SPAN_DAYS
  )
    throw new ApiError(
      400,
      'INVALID_DATE_RANGE',
      `Choose a baseline of ${BASELINE_DAYS.minimum}-${BASELINE_DAYS.maximum} days that ends before a reporting period of ${REPORTING_DAYS.minimum}-${REPORTING_DAYS.maximum} days, together spanning at most ${ENERGY_SPAN_DAYS} days, with the reporting period ending no later than today (UTC).`
    );
  return { baseline, reporting };
}

const placeholders = (count: number) => Array(count).fill('?').join(', ');

/**
 * Every numeric reading of the metric for the assets from `from` to `to`, by asset. At
 * most the account's 100,000 stored samples can match.
 */
function meterReadings(
  db: DatabaseSync,
  userId: string,
  assetIds: string[],
  metric: string,
  from: number,
  to: number
) {
  const rows = db
    .prepare(
      `SELECT t.asset_id AS asset, t.recorded_at AS at, j.value AS value FROM telemetry t JOIN json_each(t.readings_json) j ON j.key = ? AND j.type IN ('integer', 'real') WHERE t.user_id = ? AND t.asset_id IN (${placeholders(assetIds.length)}) AND t.recorded_at >= ? AND t.recorded_at <= ?`
    )
    .all(
      metric,
      userId,
      ...assetIds,
      new Date(from).toISOString(),
      new Date(to).toISOString()
    );
  const readings = new Map<string, MeterReading[]>(
    assetIds.map((id) => [id, []])
  );
  for (const row of rows)
    readings.get(String(row.asset))!.push({
      at: Date.parse(String(row.at)),
      value: Number(row.value),
    });
  return readings;
}

/**
 * Production runs of the output assets that overlap the days. Runs last at most seven
 * days, which bounds how early an overlapping run can start, so the index on start serves.
 */
function overlappingRuns(
  db: DatabaseSync,
  userId: string,
  assetIds: string[],
  from: number,
  to: number
) {
  return db
    .prepare(
      `SELECT asset_id AS asset, started_at, ended_at, good_count FROM production_runs WHERE user_id = ? AND asset_id IN (${placeholders(assetIds.length)}) AND started_at >= ? AND started_at < ? AND ended_at > ?`
    )
    .all(
      userId,
      ...assetIds,
      new Date(from - MAXIMUM_RUN_MINUTES * 60000).toISOString(),
      new Date(to).toISOString(),
      new Date(from).toISOString()
    )
    .map((row) => ({
      asset: String(row.asset),
      start: Date.parse(String(row.started_at)),
      end: Date.parse(String(row.ended_at)),
      amount: Number(row.good_count),
    }));
}

/** What in the readings left days unmeasured, for an analysis that falls short. */
function readingHints({
  parameters,
  data,
}: Pick<EnergyPerformance, 'parameters' | 'data'>) {
  const hints: string[] = [];
  const silent = data.assets.filter((asset) => asset.readings === 0);
  const resets = data.assets.reduce((sum, asset) => sum + asset.resets, 0);
  const gaps = data.assets.reduce((sum, asset) => sum + asset.gaps, 0);
  if (silent.length)
    hints.push(
      `No ${parameters.measure} readings named ${parameters.metric} were found for ${names(silent)}.`
    );
  if (resets)
    hints.push(
      `${plural(resets, 'counter reset')} left the stretch across each unmeasured.`
    );
  if (gaps)
    hints.push(
      `Readings more than ${data.maximumGapHours} hours apart left ${plural(gaps, 'gap')} unmeasured.`
    );
  return hints;
}

function interpret(
  analysis: EnergyAnalysis,
  report: Pick<EnergyPerformance, 'parameters' | 'data'>,
  measuredBaseline: number
) {
  const { parameters, data } = report;
  const hints = readingHints(report);
  if (analysis.reason === 'too-few-days')
    return [
      `${plural(measuredBaseline, 'baseline day')} of ${parameters.baseline.days} had readings covering all 24 hours on every asset; a baseline model needs at least ${MINIMUM_BASELINE_DAYS}.`,
      ...hints,
      'Check the metric name and measure, or choose a baseline with continuous readings.',
    ].join(' ');
  if (analysis.reason === 'no-production-variation')
    return `Good units were the same on every measured baseline day (${figure(analysis.baseline.goodUnits / measuredBaseline)} a day), so production cannot explain the energy used. Record production runs for ${names(data.output)}, or choose a baseline in which output varied.`;
  const model = analysis.model!;
  const parts = [
    `Over ${plural(model.observations, 'measured baseline day')}, daily energy = ${figure(model.intercept.estimate)} + ${figure(model.slope.estimate)} × good units: a base load of ${figure(model.intercept.estimate)} a day and ${figure(model.slope.estimate)} for each good unit, with R² ${model.rSquared.toFixed(2)}.`,
  ];
  if (
    model.rSquared < 0.75 ||
    (model.slope.pValue !== null && model.slope.pValue >= 0.05)
  )
    parts.push(
      'R² is below 0.75 or the slope is not significant at 5%: production explains only part of the daily energy and other drivers, such as shifts, weather or product mix, matter too, so read the expected values with care.'
    );
  const totals = analysis.reporting;
  if (!totals.days) {
    parts.push(
      'No reporting day had readings covering all 24 hours on every asset, so there is nothing to compare yet.',
      ...hints
    );
    return parts.join(' ');
  }
  const savings = totals.savings!;
  const level = `${parameters.confidence * 100}%`;
  parts.push(
    `In the reporting period the assets used ${figure(totals.energy)} over ${plural(totals.days, 'measured day')} for ${figure(totals.goodUnits)} good units${totals.energyPerUnit === null ? '' : ` (${figure(totals.energyPerUnit)} per unit)`}, against ${figure(totals.expected!)} expected from the baseline: ${
      savings >= 0
        ? `${figure(savings)} saved`
        : `${figure(-savings)} more than expected`
    }${totals.savingsPercent === null ? '' : ` (${figure(Math.abs(totals.savingsPercent))}%)`}.`,
    `At ${level} confidence the savings lie between ${figure(totals.savingsLower!)} and ${figure(totals.savingsUpper!)}${
      totals.savingsLower! > 0 || totals.savingsUpper! < 0
        ? ', so performance has changed.'
        : '; that range includes 0, so the difference may be chance.'
    }`
  );
  const outside = [
    totals.flagged.above && `${plural(totals.flagged.above, 'day')} used more`,
    totals.flagged.below && `${plural(totals.flagged.below, 'day')} used less`,
  ].filter(Boolean);
  if (outside.length)
    parts.push(
      `${outside.join(' and ')} than the ${level} prediction interval allows.`
    );
  if (totals.extrapolated)
    parts.push(
      `${plural(totals.extrapolated, 'day')} produced outside the baseline's ${figure(model.minimumX)}-${figure(model.maximumX)} good units a day, where the model extrapolates.`
    );
  return parts.join(' ');
}

const coefficient = (value: Coefficient, round: (value: number) => number) => ({
  estimate: round(value.estimate),
  standardError: round(value.standardError),
  tStatistic: ratio(value.tStatistic),
  pValue: value.pValue === null ? null : significant(value.pValue, 4),
});

/**
 * Energy performance of a set of assets: daily energy from a telemetry metric, either a
 * cumulative counter or power samples, against the good units of the output assets'
 * production runs, both spread over UTC days in proportion to time. A day is measured
 * when every asset's readings cover all of it. The measured baseline days fit
 * energy = b₀ + b₁·good units, which sets the expected energy, prediction interval, flag
 * and CUSUM of every measured day and the savings of the reporting period. Reads at most
 * the account's 100,000 telemetry samples and 20,000 production runs.
 */
export function energyPerformance(
  db: DatabaseSync,
  userId: string,
  caller: string,
  filters: Filters,
  now = Date.now()
): EnergyPerformance {
  const { baseline, reporting } = energyPeriods(filters, now);
  const outputIds = filters.outputAssetIds ?? filters.assetIds;
  const assets = new Map<string, Asset>();
  for (const id of [...filters.assetIds, ...outputIds])
    if (!assets.has(id)) assets.set(id, getAsset(db, userId, id));
  consumeLimits(
    db,
    caller,
    [{ scope: 'energy-performance', ...ENERGY_RATE }],
    now
  );
  const firstDay = midnightOf(baseline.start);
  const span = daysBetween(baseline.start, reporting.end);
  const lastEnd = firstDay + span * DAY_MS;
  const gap = MAXIMUM_GAP_HOURS[filters.measure] * 3600000;
  const readings = meterReadings(
    db,
    userId,
    filters.assetIds,
    filters.metric,
    firstDay - gap,
    lastEnd + gap
  );
  const totals = new Array<number>(span).fill(0);
  const coverage = new Array<number>(span).fill(1);
  const meters = filters.assetIds.map((id) => {
    const meter = meterEnergy(readings.get(id)!, filters.measure);
    const spread = spreadOverDays(
      meter.spans.map(({ start, end, energy }) => ({
        start,
        end,
        amount: energy,
      })),
      firstDay,
      span
    );
    for (let day = 0; day < span; day += 1) {
      totals[day] += spread.amounts[day];
      coverage[day] = Math.min(coverage[day], spread.covered[day] / DAY_MS);
    }
    return {
      assetId: id,
      name: assets.get(id)!.name,
      readings: readings.get(id)!.length,
      resets: meter.resets,
      gaps: meter.gaps,
    };
  });
  const runs = overlappingRuns(db, userId, outputIds, firstDay, lastEnd);
  const goodUnits = spreadOverDays(runs, firstDay, span).amounts;
  const reportingOffset = span - reporting.days;
  const input: DayInput[] = [];
  const covered: number[] = [];
  for (let day = 0; day < span; day += 1) {
    const period =
      day < baseline.days
        ? 'baseline'
        : day >= reportingOffset
          ? 'reporting'
          : null;
    if (!period) continue;
    input.push({
      date: dayOf(firstDay + day * DAY_MS),
      period,
      // Coverage sums whole milliseconds, so a fully covered day is exactly 1.
      energy: coverage[day] === 1 ? totals[day] : null,
      goodUnits: goodUnits[day],
    });
    covered.push(coverage[day]);
  }
  const analysis = analyseEnergy(input, filters.confidence);
  const report = {
    parameters: {
      assetIds: filters.assetIds,
      outputAssetIds: outputIds,
      metric: filters.metric,
      measure: filters.measure,
      confidence: filters.confidence,
      baseline,
      reporting,
    },
    data: {
      assets: meters,
      output: outputIds.map((id) => ({
        assetId: id,
        name: assets.get(id)!.name,
        runs: runs.filter((run) => run.asset === id).length,
      })),
      maximumGapHours: MAXIMUM_GAP_HOURS[filters.measure],
    },
  };
  const model = analysis.model;
  return {
    ...report,
    status: analysis.status,
    reason: analysis.reason,
    model: model && {
      days: model.observations,
      degreesOfFreedom: model.degreesOfFreedom,
      intercept: coefficient(model.intercept, energy),
      slope: coefficient(model.slope, significant),
      rSquared: significant(model.rSquared, 4),
      residualStandardError: energy(model.residualStandardError),
      production: {
        minimum: significant(model.minimumX),
        maximum: significant(model.maximumX),
        mean: significant(model.meanX),
      },
    },
    baseline: {
      ...analysis.baseline,
      energy: energy(analysis.baseline.energy),
      goodUnits: significant(analysis.baseline.goodUnits),
      energyPerUnit: ratio(analysis.baseline.energyPerUnit),
    },
    reporting: {
      ...analysis.reporting,
      energy: energy(analysis.reporting.energy),
      goodUnits: significant(analysis.reporting.goodUnits),
      energyPerUnit: ratio(analysis.reporting.energyPerUnit),
      expected: nullableEnergy(analysis.reporting.expected),
      expectedEnergyPerUnit: ratio(analysis.reporting.expectedEnergyPerUnit),
      savings: nullableEnergy(analysis.reporting.savings),
      savingsLower: nullableEnergy(analysis.reporting.savingsLower),
      savingsUpper: nullableEnergy(analysis.reporting.savingsUpper),
      savingsPercent:
        analysis.reporting.savingsPercent === null
          ? null
          : significant(analysis.reporting.savingsPercent, 4),
    },
    daily: analysis.days.map((day, index) => ({
      ...day,
      coverage: significant(covered[index], 4),
      energy: nullableEnergy(day.energy),
      goodUnits: significant(day.goodUnits),
      energyPerUnit: ratio(day.energyPerUnit),
      expected: nullableEnergy(day.expected),
      lower: nullableEnergy(day.lower),
      upper: nullableEnergy(day.upper),
      cusum: nullableEnergy(day.cusum),
    })),
    weekly: analysis.weeks.map((week) => ({
      ...week,
      energy: energy(week.energy),
      goodUnits: significant(week.goodUnits),
      energyPerUnit: ratio(week.energyPerUnit),
      expected: nullableEnergy(week.expected),
    })),
    interpretation: interpret(analysis, report, analysis.baseline.days),
  };
}
