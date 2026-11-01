/**
 * Energy performance indicators (EnPIs) in the sense of ISO 50001 and ISO 50006: energy
 * per good unit, and energy against a baseline model of what the production needed.
 * Pure functions shared by the API and tests.
 *
 * Energy comes from telemetry, either a cumulative counter (kWh) or power samples (kW),
 * and is spread over UTC days in proportion to time, as are the good units of production
 * runs. A regression of daily energy on daily good units over a baseline period,
 * energy = b₀ + b₁·units, gives the energy each later day would have used had nothing
 * changed: b₀ is the base load of an idle day and b₁ the energy of one more good unit.
 * Days outside the prediction interval are flagged, and the CUSUM of actual less
 * expected energy shows when performance changed and by how much (falling is saving).
 */
import {
  fitLine,
  predictionInterval,
  totalPredictionInterval,
  type LinearModel,
} from './regression';

export type EnergyMeasure = 'counter' | 'power';
export type EnergyPeriod = 'baseline' | 'reporting';
export const DAY_MS = 86400000;
const HOUR_MS = 3600000;
/**
 * The longest stretch between two readings that still measures the energy in between. A
 * counter knows the energy of any stretch exactly, but one read about daily can only be
 * spread over the day or two it spans; power samples say nothing of the power between
 * them, so they must be close together.
 */
export const MAXIMUM_GAP_HOURS: Record<EnergyMeasure, number> = {
  counter: 26,
  power: 2,
};
/** Fewer measured baseline days give too rough a model to judge later days by. */
export const MINIMUM_BASELINE_DAYS = 10;

export type MeterReading = { at: number; value: number };
export type EnergySpan = { start: number; end: number; energy: number };
export type MeterEnergy = {
  /** Measured stretches between consecutive readings, in time order. */
  spans: EnergySpan[];
  /** Drops of a counter: a replaced meter, a controller restart or a rollover. */
  resets: number;
  /** Stretches longer than the maximum gap, left unmeasured. */
  gaps: number;
};
export type DaySpan = { start: number; end: number; amount: number };
export type DayInput = {
  /** A UTC day, YYYY-MM-DD. */
  date: string;
  period: EnergyPeriod;
  /** Null when the readings do not cover the whole day. */
  energy: number | null;
  goodUnits: number;
};
export type DayResult = DayInput & {
  energyPerUnit: number | null;
  /** The baseline model's energy for the day's production, with its prediction interval. */
  expected: number | null;
  lower: number | null;
  upper: number | null;
  flag: 'above' | 'below' | null;
  /** Running sum of actual less expected energy over measured days, from the baseline start. */
  cusum: number | null;
  /** The day's production lies outside the baseline's range, so the model extrapolates. */
  extrapolated: boolean;
};
export type WeekResult = {
  /** The Monday that starts the ISO week, YYYY-MM-DD. */
  start: string;
  period: EnergyPeriod;
  /** Measured days of the week in the period; the totals cover only those. */
  days: number;
  energy: number;
  goodUnits: number;
  energyPerUnit: number | null;
  expected: number | null;
};
type Flagged = { above: number; below: number };
export type BaselineTotals = {
  days: number;
  energy: number;
  goodUnits: number;
  energyPerUnit: number | null;
  flagged: Flagged;
};
export type ReportingTotals = BaselineTotals & {
  expected: number | null;
  expectedEnergyPerUnit: number | null;
  /** Expected less actual energy: positive is energy saved. */
  savings: number | null;
  /** The savings interval at the confidence level; it excludes 0 when the change is real. */
  savingsLower: number | null;
  savingsUpper: number | null;
  savingsPercent: number | null;
  extrapolated: number;
};
export type EnergyAnalysis = {
  status: 'fitted' | 'insufficient-data';
  reason: 'too-few-days' | 'no-production-variation' | null;
  model: LinearModel | null;
  days: DayResult[];
  weeks: WeekResult[];
  baseline: BaselineTotals;
  reporting: ReportingTotals;
};

/**
 * One meter's readings in time order, with readings at the same instant merged: a counter
 * keeps the largest, so a duplicate never reads as a reset, and power their mean.
 */
function merged(readings: MeterReading[], measure: EnergyMeasure) {
  const sorted = [...readings].sort((a, b) => a.at - b.at);
  const result: (MeterReading & { count: number })[] = [];
  for (const reading of sorted) {
    const last = result[result.length - 1];
    if (!last || last.at !== reading.at) {
      result.push({ ...reading, count: 1 });
      continue;
    }
    if (measure === 'counter') last.value = Math.max(last.value, reading.value);
    else
      last.value = (last.value * last.count + reading.value) / (last.count + 1);
    last.count += 1;
  }
  return result;
}

/**
 * The energy between consecutive readings of one meter, over stretches no longer than the
 * maximum gap. A counter's energy is its rise. A reading below the one before is a reset,
 * handled as usage-based maintenance handles one: the stretch across it is left unmeasured,
 * neither counted negative nor guessed, and counting resumes from the new reading. Power
 * is integrated by the trapezoidal rule, so kW over hours gives kWh.
 */
export function meterEnergy(
  readings: MeterReading[],
  measure: EnergyMeasure
): MeterEnergy {
  const points = merged(readings, measure);
  const limit = MAXIMUM_GAP_HOURS[measure] * HOUR_MS;
  const spans: EnergySpan[] = [];
  let resets = 0;
  let gaps = 0;
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const after = points[index];
    if (measure === 'counter' && after.value < before.value) {
      resets += 1;
      continue;
    }
    if (after.at - before.at > limit) {
      gaps += 1;
      continue;
    }
    spans.push({
      start: before.at,
      end: after.at,
      energy:
        measure === 'counter'
          ? after.value - before.value
          : (((before.value + after.value) / 2) * (after.at - before.at)) /
            HOUR_MS,
    });
  }
  return { spans, resets, gaps };
}

/**
 * Spreads each span's amount over consecutive UTC days from midnight `firstDay`, in
 * proportion to the time it spends in each, and adds up how long each day is covered.
 * Only the part of a span inside the days counts. Spans of one meter never overlap, so a
 * day is fully measured when it is covered for all of its 24 hours.
 */
export function spreadOverDays(
  spans: DaySpan[],
  firstDay: number,
  days: number
) {
  const amounts = new Array<number>(days).fill(0);
  const covered = new Array<number>(days).fill(0);
  const end = firstDay + days * DAY_MS;
  for (const span of spans) {
    const length = span.end - span.start;
    if (!(length > 0)) continue;
    const from = Math.max(span.start, firstDay);
    const to = Math.min(span.end, end);
    for (
      let day = Math.floor((from - firstDay) / DAY_MS);
      day < days && firstDay + day * DAY_MS < to;
      day += 1
    ) {
      const dayStart = firstDay + day * DAY_MS;
      const overlap =
        Math.min(to, dayStart + DAY_MS) - Math.max(from, dayStart);
      amounts[day] += (span.amount * overlap) / length;
      covered[day] += overlap;
    }
  }
  return { amounts, covered };
}

/** The Monday that starts the ISO week of a UTC day, both as YYYY-MM-DD. */
export function weekStart(date: string) {
  const time = Date.parse(date + 'T00:00:00.000Z');
  const sinceMonday = (new Date(time).getUTCDay() + 6) % 7;
  return new Date(time - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

const perUnit = (energy: number, units: number) =>
  units > 0 ? energy / units : null;

function totals(days: DayResult[]): BaselineTotals {
  let energy = 0;
  let goodUnits = 0;
  let measured = 0;
  const flagged = { above: 0, below: 0 };
  for (const day of days) {
    if (day.energy === null) continue;
    measured += 1;
    energy += day.energy;
    goodUnits += day.goodUnits;
    if (day.flag) flagged[day.flag] += 1;
  }
  return {
    days: measured,
    energy,
    goodUnits,
    energyPerUnit: perUnit(energy, goodUnits),
    flagged,
  };
}

function reportingTotals(
  days: DayResult[],
  model: LinearModel | null,
  confidence: number
): ReportingTotals {
  const base = totals(days);
  const measured = days.filter((day) => day.energy !== null);
  const empty = {
    expected: null,
    expectedEnergyPerUnit: null,
    savings: null,
    savingsLower: null,
    savingsUpper: null,
    savingsPercent: null,
    extrapolated: 0,
  };
  if (!model || !measured.length) return { ...base, ...empty };
  const total = totalPredictionInterval(
    model,
    measured.map((day) => day.goodUnits),
    confidence
  );
  const savings = total.estimate - base.energy;
  const spread = total.upper - total.estimate;
  return {
    ...base,
    expected: total.estimate,
    expectedEnergyPerUnit: perUnit(total.estimate, base.goodUnits),
    savings,
    savingsLower: savings - spread,
    savingsUpper: savings + spread,
    savingsPercent:
      total.estimate > 0 ? (savings / total.estimate) * 100 : null,
    extrapolated: measured.filter((day) => day.extrapolated).length,
  };
}

function weeks(days: DayResult[]): WeekResult[] {
  const result = new Map<string, WeekResult>();
  for (const day of days) {
    const start = weekStart(day.date);
    const key = `${day.period}:${start}`;
    const week = result.get(key) ?? {
      start,
      period: day.period,
      days: 0,
      energy: 0,
      goodUnits: 0,
      energyPerUnit: null,
      expected: null,
    };
    if (day.energy !== null) {
      week.days += 1;
      week.energy += day.energy;
      week.goodUnits += day.goodUnits;
      if (day.expected !== null)
        week.expected = (week.expected ?? 0) + day.expected;
    }
    result.set(key, week);
  }
  return [...result.values()].map((week) => ({
    ...week,
    energyPerUnit: perUnit(week.energy, week.goodUnits),
  }));
}

/**
 * The energy performance of days in date order, baseline days before reporting days.
 * The baseline's measured days fit energy against good units; with fewer than 10 of them,
 * or production that never varies (so the slope is undetermined), the status is
 * insufficient-data and only the per-unit figures are given. Otherwise every measured day
 * gets its expected energy and prediction interval at `confidence`, a flag when it lies
 * outside, and the CUSUM, which over the baseline ends at 0 by construction.
 */
export function analyseEnergy(
  input: DayInput[],
  confidence: number
): EnergyAnalysis {
  const baseline = input.filter(
    (day) => day.period === 'baseline' && day.energy !== null
  );
  const model =
    baseline.length >= MINIMUM_BASELINE_DAYS
      ? fitLine(
          baseline.map((day) => day.goodUnits),
          baseline.map((day) => day.energy!)
        )
      : null;
  let cusum = 0;
  const days = input.map((day): DayResult => {
    const result: DayResult = {
      ...day,
      energyPerUnit:
        day.energy === null ? null : perUnit(day.energy, day.goodUnits),
      expected: null,
      lower: null,
      upper: null,
      flag: null,
      cusum: null,
      extrapolated: false,
    };
    if (!model || day.energy === null) return result;
    const prediction = predictionInterval(model, day.goodUnits, confidence);
    cusum += day.energy - prediction.estimate;
    return {
      ...result,
      expected: prediction.estimate,
      lower: prediction.lower,
      upper: prediction.upper,
      flag:
        day.energy > prediction.upper
          ? 'above'
          : day.energy < prediction.lower
            ? 'below'
            : null,
      cusum,
      extrapolated:
        day.goodUnits < model.minimumX || day.goodUnits > model.maximumX,
    };
  });
  return {
    status: model ? 'fitted' : 'insufficient-data',
    reason: model
      ? null
      : baseline.length < MINIMUM_BASELINE_DAYS
        ? 'too-few-days'
        : 'no-production-variation',
    model,
    days,
    weeks: weeks(days),
    baseline: totals(days.filter((day) => day.period === 'baseline')),
    reporting: reportingTotals(
      days.filter((day) => day.period === 'reporting'),
      model,
      confidence
    ),
  };
}
