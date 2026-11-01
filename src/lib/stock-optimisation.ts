/**
 * Spare-parts stock policy from demand history. Parts are ranked by annual usage value
 * into ABC classes and by the variability of their demand per period into XYZ classes.
 * The policy is continuous review with a reorder point s and an order quantity Q: an
 * order is due when stock plus what is on order falls to s or below, as the inventory
 * rules have it, and s covers the mean demand over the supplier lead time plus safety
 * stock for a cycle service level, the probability that a replenishment cycle ends
 * without a stock-out. Lead-time demand is normal with the mean and variance per period
 * scaled to the lead time, or Poisson for slow movers counted in whole units, whose few
 * units the normal approximation describes badly. Q is the Harris-Wilson economic order
 * quantity, which balances the cost of ordering against the cost of holding stock. Pure
 * functions shared by the API and tests.
 */
import { chiSquareQuantile, regularizedGamma } from './reliability-growth';

export type AbcClass = 'A' | 'B' | 'C';
export type XyzClass = 'X' | 'Y' | 'Z';
export type DemandModel = 'normal' | 'poisson';
export type DemandPeriod = 'week' | 'month';

/**
 * Period lengths in days, with the default and largest number of periods analysed (about
 * a year, and three years at most). A month is a twelfth of a 365.25-day year, so every
 * period has the same length.
 */
export const DEMAND_PERIODS: Record<
  DemandPeriod,
  { days: number; default: number; maximum: number }
> = {
  week: { days: 7, default: 52, maximum: 156 },
  month: { days: 30.4375, default: 12, maximum: 36 },
};
/** Fewer periods than this give too rough a mean and variability to set stock by. */
export const MINIMUM_PERIODS = 6;
export const YEAR_DAYS = 365.25;
/** Shares of the total annual usage value that close the A and B classes. */
export const ABC_LIMITS = { A: 0.8, B: 0.95 } as const;
/** Coefficients of variation of demand per period that close the X and Y classes. */
export const XYZ_LIMITS = { X: 0.5, Y: 1 } as const;
/** Mean lead-time demand below which whole-unit demand is modelled as Poisson. */
export const SLOW_MOVER_DEMAND = 10;
/** Significance of the index-of-dispersion test that rejects the Poisson model. */
export const DISPERSION_SIGNIFICANCE = 0.05;
/** The largest reorder point or reorder quantity a part takes. */
export const SETTING_LIMIT = 1e9;
/** e^-mean underflows near 745, so Poisson sums stop well before. */
const POISSON_MEAN_LIMIT = 700;
const EPSILON = 1e-9;

export type DemandSummary = {
  periods: number;
  total: number;
  mean: number;
  /** Sample standard deviation, with n - 1; 0 for a single period. */
  standardDeviation: number;
  /** Standard deviation over mean; null without demand. */
  coefficientOfVariation: number | null;
};
export type LeadTimeDemand = {
  model: DemandModel;
  mean: number;
  standardDeviation: number;
};
export type PolicyInput = {
  /** Demand in each period, oldest first, with some demand in at least one. */
  demand: number[];
  periodDays: number;
  leadTimeDays: number;
  serviceLevel: number;
  /** Demand comes in whole units: settings are whole and the Poisson model may apply. */
  wholeUnits: boolean;
  orderingCost: number;
  /** Cost of holding one unit for a year; 0 for a part without a cost. */
  holdingCost: number;
};
export type StockPolicy = {
  demand: DemandSummary;
  annualDemand: number;
  leadTime: LeadTimeDemand;
  reorderPoint: number;
  /** The reorder point less the mean lead-time demand. */
  safetyStock: number;
  /** The cycle service level the reorder point gives, at least the one asked for. */
  serviceLevel: number;
  /** The economic order quantity; null without a holding cost, where it has no optimum. */
  orderQuantity: number | null;
};

/** The standard normal distribution function, from erf(|x|/√2) = P(1/2, x²/2). */
export function normalCdf(x: number) {
  const half = regularizedGamma(0.5, (x * x) / 2) / 2;
  return x < 0 ? 0.5 - half : 0.5 + half;
}

/**
 * The standard normal quantile. Z² is χ² with one degree of freedom, so |z| is the root
 * of the χ² quantile at |2p - 1|, which the reliability growth analysis already inverts.
 */
export function normalQuantile(probability: number) {
  if (!(probability > 0 && probability < 1))
    throw new RangeError('normalQuantile needs a probability in (0, 1)');
  if (probability === 0.5) return 0;
  const root = Math.sqrt(chiSquareQuantile(Math.abs(2 * probability - 1), 1));
  return probability < 0.5 ? -root : root;
}

function assertPoissonMean(mean: number) {
  if (!(mean >= 0 && mean <= POISSON_MEAN_LIMIT))
    throw new RangeError(
      `Poisson means must lie between 0 and ${POISSON_MEAN_LIMIT}`
    );
}

/**
 * P(N ≤ count) for a Poisson count with this mean, summing the terms until the rest
 * cannot change the sum.
 */
export function poissonCdf(count: number, mean: number) {
  assertPoissonMean(mean);
  if (count < 0) return 0;
  let term = Math.exp(-mean);
  let sum = term;
  for (let k = 1; k <= count; k += 1) {
    term *= mean / k;
    sum += term;
    if (k > mean && term <= sum * 1e-17) break;
  }
  return Math.min(1, sum);
}

/** The smallest count k with P(N ≤ k) at least `probability`, for a Poisson count. */
export function poissonQuantile(probability: number, mean: number) {
  if (!(probability > 0 && probability < 1))
    throw new RangeError('poissonQuantile needs a probability in (0, 1)');
  assertPoissonMean(mean);
  let term = Math.exp(-mean);
  let sum = term;
  let count = 0;
  // Within 1e-12 counts as reached, so rounding in the sum never adds a unit.
  while (sum < probability - 1e-12) {
    count += 1;
    term *= mean / count;
    sum += term;
  }
  return count;
}

export function summariseDemand(demand: number[]): DemandSummary {
  const periods = demand.length;
  const total = demand.reduce((sum, value) => sum + value, 0);
  const mean = periods ? total / periods : 0;
  const squares = demand.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  const standardDeviation =
    periods > 1 ? Math.sqrt(squares / (periods - 1)) : 0;
  return {
    periods,
    total,
    mean,
    standardDeviation,
    coefficientOfVariation: mean > 0 ? standardDeviation / mean : null,
  };
}

/**
 * Fisher's index-of-dispersion test. For Poisson counts (n - 1)s²/x̄ is χ² with n - 1
 * degrees of freedom; a larger value at the significance level means demand varies more
 * than a Poisson process allows, as when a part is drawn several at a time.
 */
export function overdispersed(
  summary: DemandSummary,
  significance = DISPERSION_SIGNIFICANCE
) {
  if (summary.periods < 2 || !(summary.mean > 0)) return false;
  const index =
    ((summary.periods - 1) * summary.standardDeviation ** 2) / summary.mean;
  return index > chiSquareQuantile(1 - significance, summary.periods - 1);
}

/**
 * ABC classes for annual usage values, in the order given. Ranked by value, a part is A
 * while the parts ranked above it make up less than 80% of the total and B while they
 * make up less than 95%, so A holds at least 80% of the value and the most valuable part
 * is always A. Parts without usage are C, and every part is when nothing was used.
 * Equal values keep the order given.
 */
export function abcClasses(values: number[]): AbcClass[] {
  const classes = values.map((): AbcClass => 'C');
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return classes;
  const ranked = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => b.value - a.value || a.index - b.index);
  // Sums such as 0.1 + 0.7 fall a rounding error short of a limit they reach.
  const slack = total * EPSILON;
  let above = 0;
  for (const { value, index } of ranked) {
    if (above < ABC_LIMITS.A * total - slack) classes[index] = 'A';
    else if (above < ABC_LIMITS.B * total - slack) classes[index] = 'B';
    above += value;
  }
  return classes;
}

/** X for steady demand, Y for variable and Z for erratic, by coefficient of variation. */
export function xyzClass(coefficientOfVariation: number): XyzClass {
  if (coefficientOfVariation <= XYZ_LIMITS.X) return 'X';
  return coefficientOfVariation <= XYZ_LIMITS.Y ? 'Y' : 'Z';
}

/** Harris-Wilson: √(2DS/H) for annual demand D, cost S per order and H per unit-year. */
export function economicOrderQuantity(
  annualDemand: number,
  orderingCost: number,
  holdingCost: number
) {
  return Math.sqrt((2 * annualDemand * orderingCost) / holdingCost);
}

/**
 * Demand over the lead time, with the mean and variance per period scaled by the lead
 * time in periods, as for independent periods. Slow movers counted in whole units are
 * Poisson unless their demand is overdispersed: lumpy demand keeps the normal model with
 * its observed variability, which the Poisson model would understate.
 */
export function leadTimeDemand(
  demand: DemandSummary,
  periodDays: number,
  leadTimeDays: number,
  wholeUnits: boolean
): LeadTimeDemand {
  const periods = leadTimeDays / periodDays;
  const mean = demand.mean * periods;
  const poisson =
    wholeUnits && mean < SLOW_MOVER_DEMAND && !overdispersed(demand);
  return {
    model: poisson ? 'poisson' : 'normal',
    mean,
    standardDeviation: demand.standardDeviation * Math.sqrt(periods),
  };
}

/**
 * The probability that lead-time demand does not exceed the reorder point. Stock counted
 * in whole units only reorders at whole positions, so a fractional point acts as the
 * whole number below it.
 */
export function cycleServiceLevel(
  leadTime: LeadTimeDemand,
  reorderPoint: number,
  wholeUnits: boolean
) {
  const point = wholeUnits ? Math.floor(reorderPoint + EPSILON) : reorderPoint;
  if (leadTime.model === 'poisson') return poissonCdf(point, leadTime.mean);
  if (!(leadTime.standardDeviation > 0)) return point >= leadTime.mean ? 1 : 0;
  return normalCdf((point - leadTime.mean) / leadTime.standardDeviation);
}

/** Up to whole units, or to the thousandth of a unit the API keeps. */
const roundUp = (value: number, wholeUnits: boolean) =>
  wholeUnits
    ? Math.ceil(value - EPSILON)
    : Math.ceil(value * 1000 - EPSILON) / 1000;
const roundOrder = (value: number, wholeUnits: boolean) =>
  wholeUnits
    ? Math.max(1, Math.round(value))
    : Math.max(0.001, Math.round(value * 1000) / 1000);

/**
 * The reorder point and economic order quantity for a part's demand. The normal reorder
 * point μ + zσ is rounded up; the Poisson one is the smallest count that reaches the
 * service level, and at least one unit, since a reorder point of 0 switches reordering
 * off. Both are capped at the largest setting a part takes.
 */
export function stockPolicy(input: PolicyInput): StockPolicy {
  const demand = summariseDemand(input.demand);
  if (!(demand.mean > 0))
    throw new RangeError('stockPolicy needs demand in at least one period');
  const leadTime = leadTimeDemand(
    demand,
    input.periodDays,
    input.leadTimeDays,
    input.wholeUnits
  );
  const point =
    leadTime.model === 'poisson'
      ? Math.max(1, poissonQuantile(input.serviceLevel, leadTime.mean))
      : roundUp(
          leadTime.mean +
            normalQuantile(input.serviceLevel) * leadTime.standardDeviation,
          input.wholeUnits
        );
  const reorderPoint = Math.min(SETTING_LIMIT, point);
  const annualDemand = demand.mean * (YEAR_DAYS / input.periodDays);
  return {
    demand,
    annualDemand,
    leadTime,
    reorderPoint,
    safetyStock: reorderPoint - leadTime.mean,
    serviceLevel: cycleServiceLevel(leadTime, reorderPoint, input.wholeUnits),
    orderQuantity:
      input.holdingCost > 0
        ? Math.min(
            SETTING_LIMIT,
            roundOrder(
              economicOrderQuantity(
                annualDemand,
                input.orderingCost,
                input.holdingCost
              ),
              input.wholeUnits
            )
          )
        : null,
  };
}
