/**
 * The asset health index: one number from 0 (act now) to 100 (nothing calls for
 * attention) that a maintenance manager scans first. These pure functions turn facts the
 * server gathers about one asset at one instant into the index, so the weights, windows
 * and thresholds below are its whole definition.
 *
 * Each component scores 0-100 from its own facts. The index is the weighted mean of the
 * components that apply: one without data (no telemetry reported, no preventive work
 * due) is left out and its weight shared among the rest in proportion, so missing
 * instrumentation neither helps nor hurts an asset. An unacknowledged critical alert
 * then caps the index, since it needs a response whatever else looks fine.
 */

export const HEALTH_COMPONENTS = [
  'alerts',
  'anomalies',
  'failures',
  'preventive',
  'backlog',
  'freshness',
] as const;
export type HealthComponentKey = (typeof HEALTH_COMPONENTS)[number];

/** Nominal weights, summing to 100. */
export const HEALTH_WEIGHTS: Record<HealthComponentKey, number> = {
  alerts: 25,
  anomalies: 15,
  failures: 20,
  preventive: 15,
  backlog: 15,
  freshness: 10,
};

export const HEALTH_LABELS: Record<HealthComponentKey, string> = {
  alerts: 'Active alerts',
  anomalies: 'Unusual readings',
  failures: 'Failure history',
  preventive: 'Preventive work',
  backlog: 'Open work',
  freshness: 'Telemetry freshness',
};

/** Lowest score of each band, best first. */
export const HEALTH_BANDS = [
  { band: 'good', minimum: 80 },
  { band: 'watch', minimum: 60 },
  { band: 'poor', minimum: 40 },
  { band: 'critical', minimum: 0 },
] as const;
export type HealthBand = (typeof HEALTH_BANDS)[number]['band'];

/** An unacknowledged critical alert holds the index at 59, the top of `poor`, at best. */
export const UNACKNOWLEDGED_CRITICAL_CAP = 59;

/** Points each active alert costs; an acknowledged alert costs half. */
export const ALERT_PENALTY = { critical: 50, warning: 20 } as const;
export const ACKNOWLEDGED_ALERT_FACTOR = 0.5;

/**
 * Readings are screened over this window with the anomaly screen's standard cutoff
 * (robust score above 3.5). A metric needs this many readings to be screened, so a
 * handful of samples cannot condemn an asset.
 */
export const ANOMALY_WINDOW_DAYS = 7;
export const ANOMALY_MINIMUM_READINGS = 24;
/** Share of one metric's readings flagged unusual at which the component reaches 0. */
export const ANOMALY_SHARE_AT_ZERO = 0.1;

/** Failures are traced over a year of service, as Weibull traces lives. */
export const FAILURE_WINDOW_DAYS = 365;
/** Points per failure a year of service, up to the cap. */
export const FAILURE_RATE_PENALTY = 15;
export const FAILURE_RATE_PENALTY_CAP = 70;
/** Service shorter than this is rated as this long, so a new asset's first failure is not a rate of dozens a year. */
export const MINIMUM_EXPOSURE_DAYS = 90;
/** A failure today costs this many points more, fading to none after RECENT_FAILURE_DAYS. */
export const RECENT_FAILURE_PENALTY = 30;
export const RECENT_FAILURE_DAYS = 90;

/** Preventive and inspection orders due in this window count towards compliance. */
export const COMPLIANCE_WINDOW_DAYS = 90;
/** Points each overdue preventive or inspection order costs on top of the missed compliance. */
export const OVERDUE_ORDER_PENALTY = 15;

/** Each open order costs up to this many points, in proportion to its age up to BACKLOG_FULL_AGE_DAYS. */
export const BACKLOG_ORDER_PENALTY = 25;
export const BACKLOG_FULL_AGE_DAYS = 30;
/** Points more for each open order past a service-level target (response or resolution). */
export const SLA_BREACH_PENALTY = 20;
/** Points more for each open order still open after the week it was scheduled for. */
export const MISSED_WEEK_PENALTY = 10;

/** A reading within FRESH_HOURS scores 100, one STALE_HOURS old or older scores 0. */
export const FRESH_HOURS = 1;
export const STALE_HOURS = 24;

/** The trend compares the index with the same calculation this many days earlier. */
export const TREND_DAYS = 30;
/** Changes smaller than this many points are steady. */
export const TREND_STEADY_POINTS = 5;

export type HealthFacts = {
  /** Alerts active at the instant, by severity and whether acknowledged. */
  alerts: {
    critical: number;
    warning: number;
    acknowledgedCritical: number;
    acknowledgedWarning: number;
  };
  /** Each metric with at least ANOMALY_MINIMUM_READINGS readings in the window. */
  anomalies: { metric: string; readings: number; unusual: number }[];
  failures: {
    failures: number;
    exposureHours: number;
    daysSinceLastFailure: number | null;
  };
  preventive: {
    due: number;
    onTime: number;
    overdue: number;
    mostOverdueDays: number;
  };
  /**
   * Ages in days of the orders open on the asset, how many of them are past a
   * service-level target and how many are still open after their scheduled week.
   */
  backlog: { ages: number[]; breached: number; missedWeek: number };
  /** Silence is expected unless the asset is active; null hours when it never reported. */
  freshness: { monitored: boolean; hoursSinceLastReading: number | null };
};

export type HealthComponent = {
  key: HealthComponentKey;
  label: string;
  applies: boolean;
  /** 0-100, null when the component does not apply. */
  value: number | null;
  weight: number;
  /** The weight after shares of components that do not apply are given out. */
  effectiveWeight: number;
  /** Points this component adds to the index: value x effectiveWeight / 100. */
  contribution: number;
  driver: string;
};

export type HealthIndex = {
  score: number;
  band: HealthBand;
  /** Why the index is held below the sum of contributions, when it is. */
  cappedBy: string | null;
  components: HealthComponent[];
};

export type HealthTrend = {
  previousScore: number;
  change: number;
  direction: 'improving' | 'steady' | 'worsening';
};

type Scored = { value: number | null; driver: string };

const clamp = (value: number) => Math.min(100, Math.max(0, value));
const plural = (count: number, word: string) =>
  `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;
const round1 = (value: number) => Math.round(value * 10) / 10;
const days = (count: number) =>
  count < 1 ? 'less than a day' : plural(Math.floor(count), 'day');
const age = (count: number) => (count < 1 ? 'today' : `${days(count)} ago`);

export function scoreAlerts(facts: HealthFacts['alerts']): Scored {
  const total = facts.critical + facts.warning;
  const acknowledged = facts.acknowledgedCritical + facts.acknowledgedWarning;
  const penalty =
    ALERT_PENALTY.critical *
      (facts.critical -
        facts.acknowledgedCritical * (1 - ACKNOWLEDGED_ALERT_FACTOR)) +
    ALERT_PENALTY.warning *
      (facts.warning -
        facts.acknowledgedWarning * (1 - ACKNOWLEDGED_ALERT_FACTOR));
  if (!total) return { value: 100, driver: 'No active alerts.' };
  const counts = [
    facts.critical && `${facts.critical} critical`,
    facts.warning && `${facts.warning} warning`,
  ].filter(Boolean);
  return {
    value: Math.round(clamp(100 - penalty)),
    driver: `${counts.join(' and ')} alert${total === 1 ? '' : 's'} active${acknowledged ? `, ${acknowledged} acknowledged` : ''}.`,
  };
}

export function scoreAnomalies(facts: HealthFacts['anomalies']): Scored {
  if (!facts.length)
    return {
      value: null,
      driver: `Too few readings in the last ${ANOMALY_WINDOW_DAYS} days to screen.`,
    };
  const share = (metric: (typeof facts)[number]) =>
    metric.unusual / metric.readings;
  const worst = facts.reduce((a, b) =>
    share(b) > share(a) || (share(b) === share(a) && b.metric < a.metric)
      ? b
      : a
  );
  const readings = facts.reduce((sum, metric) => sum + metric.readings, 0);
  if (!worst.unusual)
    return {
      value: 100,
      driver: `No unusual readings among ${plural(readings, 'reading')} in the last ${ANOMALY_WINDOW_DAYS} days.`,
    };
  return {
    value: Math.round(clamp(100 * (1 - share(worst) / ANOMALY_SHARE_AT_ZERO))),
    driver: `${worst.metric}: ${worst.unusual} of ${plural(worst.readings, 'reading')} unusual (${round1(share(worst) * 100)}%) in the last ${ANOMALY_WINDOW_DAYS} days.`,
  };
}

/** Failures a year of service, with service rated at least MINIMUM_EXPOSURE_DAYS long. */
export function failuresPerYear(failures: number, exposureHours: number) {
  return (
    (failures * 365 * 24) / Math.max(exposureHours, MINIMUM_EXPOSURE_DAYS * 24)
  );
}

export function scoreFailures(facts: HealthFacts['failures']): Scored {
  if (!facts.failures)
    return {
      value: 100,
      driver: `No failures in the last ${FAILURE_WINDOW_DAYS} days.`,
    };
  const rate = failuresPerYear(facts.failures, facts.exposureHours);
  const recency =
    facts.daysSinceLastFailure === null
      ? 0
      : RECENT_FAILURE_PENALTY *
        Math.max(0, 1 - facts.daysSinceLastFailure / RECENT_FAILURE_DAYS);
  const penalty =
    Math.min(FAILURE_RATE_PENALTY_CAP, FAILURE_RATE_PENALTY * rate) + recency;
  return {
    value: Math.round(clamp(100 - penalty)),
    driver: `${plural(facts.failures, 'failure')} in the last ${FAILURE_WINDOW_DAYS} days (${round1(rate)} a year of service)${facts.daysSinceLastFailure === null ? '' : `, the last reported ${age(facts.daysSinceLastFailure)}`}.`,
  };
}

export function scorePreventive(facts: HealthFacts['preventive']): Scored {
  if (!facts.due && !facts.overdue)
    return {
      value: null,
      driver: `No preventive work due in the last ${COMPLIANCE_WINDOW_DAYS} days.`,
    };
  const compliance = facts.due ? (100 * facts.onTime) / facts.due : 100;
  const parts = [];
  if (facts.due)
    parts.push(
      `${facts.onTime} of ${plural(facts.due, 'order')} due in the last ${COMPLIANCE_WINDOW_DAYS} days done on time`
    );
  if (facts.overdue)
    parts.push(
      `${facts.overdue} overdue${facts.overdue === 1 ? '' : ', the most'} by ${days(facts.mostOverdueDays)}`
    );
  return {
    value: Math.round(
      clamp(compliance - OVERDUE_ORDER_PENALTY * facts.overdue)
    ),
    driver: parts.join('; ') + '.',
  };
}

/**
 * Open work scores its age, and the commitments it has already missed: a service-level
 * target, or the week a planner scheduled it for.
 */
export function scoreBacklog(facts: HealthFacts['backlog']): Scored {
  if (!facts.ages.length) return { value: 100, driver: 'No open work orders.' };
  const penalty =
    facts.ages.reduce(
      (sum, days) =>
        sum + BACKLOG_ORDER_PENALTY * Math.min(1, days / BACKLOG_FULL_AGE_DAYS),
      0
    ) +
    SLA_BREACH_PENALTY * facts.breached +
    MISSED_WEEK_PENALTY * facts.missedWeek;
  const oldest = Math.max(...facts.ages);
  const parts = [
    `${plural(facts.ages.length, 'open work order')}, the oldest opened ${age(oldest)}`,
  ];
  if (facts.breached)
    parts.push(
      `${facts.breached} past ${facts.breached === 1 ? 'its service-level target' : 'their service-level targets'}`
    );
  if (facts.missedWeek)
    parts.push(
      `${facts.missedWeek} still open after ${facts.missedWeek === 1 ? 'its scheduled week' : 'their scheduled weeks'}`
    );
  return {
    value: Math.round(clamp(100 - penalty)),
    driver: parts.join('; ') + '.',
  };
}

export function scoreFreshness(facts: HealthFacts['freshness']): Scored {
  if (!facts.monitored)
    return {
      value: null,
      driver: 'Not active, so no telemetry is expected.',
    };
  const hours = facts.hoursSinceLastReading;
  if (hours === null)
    return { value: null, driver: 'No telemetry reported yet.' };
  const value =
    hours <= FRESH_HOURS
      ? 100
      : (100 * (STALE_HOURS - Math.min(hours, STALE_HOURS))) /
        (STALE_HOURS - FRESH_HOURS);
  const ago =
    hours < 1
      ? 'less than an hour ago'
      : hours < 48
        ? `${plural(Math.floor(hours), 'hour')} ago`
        : age(hours / 24);
  return { value: Math.round(value), driver: `Last reading ${ago}.` };
}

const scorers: {
  [Key in HealthComponentKey]: (facts: HealthFacts[Key]) => Scored;
} = {
  alerts: scoreAlerts,
  anomalies: scoreAnomalies,
  failures: scoreFailures,
  preventive: scorePreventive,
  backlog: scoreBacklog,
  freshness: scoreFreshness,
};

export function healthBand(score: number): HealthBand {
  return HEALTH_BANDS.find((entry) => score >= entry.minimum)!.band;
}

export function healthIndex(facts: HealthFacts): HealthIndex {
  const scored = HEALTH_COMPONENTS.map((key) => ({
    key,
    ...(scorers[key] as (facts: unknown) => Scored)(facts[key]),
  }));
  // Alerts, failures and open work always apply, so the shared weight is never zero.
  const applied = scored
    .filter((entry) => entry.value !== null)
    .reduce((sum, entry) => sum + HEALTH_WEIGHTS[entry.key], 0);
  let total = 0;
  const components = scored.map((entry): HealthComponent => {
    const effective =
      entry.value === null ? 0 : (HEALTH_WEIGHTS[entry.key] * 100) / applied;
    const contribution = ((entry.value ?? 0) * effective) / 100;
    total += contribution;
    return {
      key: entry.key,
      label: HEALTH_LABELS[entry.key],
      applies: entry.value !== null,
      value: entry.value,
      weight: HEALTH_WEIGHTS[entry.key],
      effectiveWeight: round1(effective),
      contribution: round1(contribution),
      driver: entry.driver,
    };
  });
  const capped =
    facts.alerts.critical > facts.alerts.acknowledgedCritical &&
    total > UNACKNOWLEDGED_CRITICAL_CAP;
  const score = Math.round(capped ? UNACKNOWLEDGED_CRITICAL_CAP : total);
  return {
    score,
    band: healthBand(score),
    cappedBy: capped
      ? `An unacknowledged critical alert holds the index at ${UNACKNOWLEDGED_CRITICAL_CAP} or below.`
      : null,
    components,
  };
}

export function healthTrend(current: number, previous: number): HealthTrend {
  const change = current - previous;
  return {
    previousScore: previous,
    change,
    direction:
      Math.abs(change) < TREND_STEADY_POINTS
        ? 'steady'
        : change > 0
          ? 'improving'
          : 'worsening',
  };
}

/**
 * The component that costs the index the most points, or null when none costs any. A
 * capped index is held down by its alerts, whatever else costs points.
 */
export function mainDriver(index: HealthIndex) {
  let worst: HealthComponent | null = null;
  let lost = 0;
  for (const component of index.components) {
    const missing = component.effectiveWeight - component.contribution;
    if (
      (index.cappedBy && component.key === 'alerts') ||
      (!index.cappedBy && missing > lost)
    ) {
      worst = component;
      lost = missing;
    }
  }
  return worst && { key: worst.key, driver: worst.driver };
}
