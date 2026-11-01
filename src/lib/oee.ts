/**
 * Measured overall equipment effectiveness from recorded production runs.
 *
 * Planned production time is split into downtime (availability loss), net run time and
 * fully productive time. Ideal cycle time converts unit counts into time, so:
 *   availability = run time / planned time
 *   performance  = ideal time of all units / run time
 *   quality      = ideal time of good units / ideal time of all units
 *   OEE          = ideal time of good units / planned time = A x P x Q
 * Weighting quality by ideal time keeps A x P x Q exact when runs with different cycle
 * times are combined.
 */
export type RunFigures = {
  plannedMinutes: number;
  downtimeMinutes: number;
  idealCycleSeconds: number;
  totalCount: number;
  goodCount: number;
};
export type RunWindow = RunFigures & {
  startedAt: string;
  endedAt: string;
  downtimeReasons: DowntimeReason[];
};
export type DowntimeReason = { reason: string; minutes: number };
export type Losses = {
  availabilityMinutes: number;
  performanceMinutes: number;
  qualityMinutes: number;
};
export type OeeFigures = {
  plannedMinutes: number;
  runMinutes: number;
  fullyProductiveMinutes: number;
  totalCount: number;
  goodCount: number;
  availabilityPercent: number | null;
  performancePercent: number | null;
  qualityPercent: number | null;
  oeePercent: number | null;
  losses: Losses;
};
export type ParetoItem = {
  reason: string;
  minutes: number;
  percent: number;
  cumulativePercent: number;
};

export const MAXIMUM_RUN_MINUTES = 7 * 24 * 60;
export const UNCLASSIFIED_DOWNTIME = 'Unclassified';
const TOLERANCE = 1e-9;
const round = (value: number) => Math.round(value * 100) / 100;
const ratio = (part: number, whole: number) =>
  whole > 0 ? round((part / whole) * 100) : null;

/** Explain the first inconsistency in a run, or return null when it is coherent. */
export function runIssue(run: RunWindow, now: number): string | null {
  const start = Date.parse(run.startedAt);
  const end = Date.parse(run.endedAt);
  const duration = (end - start) / 60000;
  if (!(end > start)) return 'The run must end after it starts.';
  if (duration > MAXIMUM_RUN_MINUTES)
    return 'Record runs of at most seven days; split longer periods.';
  if (end > now + 300000)
    return 'The run cannot end more than five minutes in the future.';
  if (run.plannedMinutes > duration + TOLERANCE)
    return 'Planned production time cannot exceed the run duration.';
  if (run.downtimeMinutes > run.plannedMinutes + TOLERANCE)
    return 'Downtime cannot exceed planned production time.';
  const reasons = run.downtimeReasons.reduce(
    (sum, item) => sum + item.minutes,
    0
  );
  if (reasons > run.downtimeMinutes + TOLERANCE)
    return 'Downtime reasons cannot add up to more than the downtime.';
  if (run.goodCount > run.totalCount)
    return 'Good units cannot exceed total units.';
  const runSeconds = (run.plannedMinutes - run.downtimeMinutes) * 60;
  if (run.totalCount * run.idealCycleSeconds > runSeconds * (1 + TOLERANCE))
    return 'Total units at the ideal cycle time need more time than the run had. Check the ideal cycle time, counts and downtime.';
  return null;
}

function figures(
  planned: number,
  downtime: number,
  net: number,
  productive: number,
  totalCount: number,
  goodCount: number
): OeeFigures {
  const runMinutes = planned - downtime;
  return {
    plannedMinutes: round(planned),
    runMinutes: round(runMinutes),
    fullyProductiveMinutes: round(productive),
    totalCount,
    goodCount,
    availabilityPercent: ratio(runMinutes, planned),
    performancePercent: ratio(net, runMinutes),
    qualityPercent: ratio(productive, net),
    oeePercent: ratio(productive, planned),
    losses: {
      availabilityMinutes: round(downtime),
      performanceMinutes: round(Math.max(0, runMinutes - net)),
      qualityMinutes: round(Math.max(0, net - productive)),
    },
  };
}

/** OEE of one run or of several runs combined by time. */
export function combineRuns(runs: RunFigures[]): OeeFigures {
  let planned = 0;
  let downtime = 0;
  let net = 0;
  let productive = 0;
  let totalCount = 0;
  let goodCount = 0;
  for (const run of runs) {
    planned += run.plannedMinutes;
    downtime += run.downtimeMinutes;
    net += (run.idealCycleSeconds * run.totalCount) / 60;
    productive += (run.idealCycleSeconds * run.goodCount) / 60;
    totalCount += run.totalCount;
    goodCount += run.goodCount;
  }
  return figures(planned, downtime, net, productive, totalCount, goodCount);
}

/** Downtime by reason, largest first, with any unexplained downtime as its own bar. */
export function downtimePareto(
  runs: Pick<RunWindow, 'downtimeMinutes' | 'downtimeReasons'>[]
): ParetoItem[] {
  const totals = new Map<string, number>();
  let unclassified = 0;
  for (const run of runs) {
    let explained = 0;
    for (const item of run.downtimeReasons) {
      totals.set(item.reason, (totals.get(item.reason) ?? 0) + item.minutes);
      explained += item.minutes;
    }
    unclassified += Math.max(0, run.downtimeMinutes - explained);
  }
  if (unclassified > TOLERANCE)
    totals.set(
      UNCLASSIFIED_DOWNTIME,
      (totals.get(UNCLASSIFIED_DOWNTIME) ?? 0) + unclassified
    );
  const items = [...totals]
    .filter(([, minutes]) => minutes > 0)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const total = items.reduce((sum, [, minutes]) => sum + minutes, 0);
  let running = 0;
  return items.map(([reason, minutes]) => {
    running += minutes;
    return {
      reason,
      minutes: round(minutes),
      percent: round((minutes / total) * 100),
      cumulativePercent: round((running / total) * 100),
    };
  });
}
