/**
 * Ordinary least squares on one explanatory variable, with the inference that goes with
 * it. Pure functions shared by the API and tests.
 *
 * For n points (xᵢ, yᵢ) the line ŷ = b₀ + b₁x that minimises the squared residuals has
 * b₁ = Sxy / Sxx and b₀ = ȳ - b₁x̄, where Sxx = Σ(xᵢ - x̄)² and Sxy = Σ(xᵢ - x̄)(yᵢ - ȳ).
 * The residual variance s² = SSE / (n - 2) estimates the variance of the errors, so
 * se(b₁) = s / √Sxx and se(b₀) = s·√(1/n + x̄²/Sxx). With independent, normal errors of
 * constant variance each coefficient over its standard error follows Student's t with
 * n - 2 degrees of freedom, which gives its p-value, and a new observation at x₀ lies
 * within ŷ₀ ± t·s·√(1 + 1/n + (x₀ - x̄)²/Sxx) with the chosen probability.
 */
import { logGamma } from './weibull';

export type Coefficient = {
  estimate: number;
  standardError: number;
  /** The estimate over its standard error; null for a perfect fit, whose error is 0. */
  tStatistic: number | null;
  /** Two-sided p-value of the estimate being 0; null for a perfect fit. */
  pValue: number | null;
};
export type LinearModel = {
  observations: number;
  /** n - 2: two coefficients are estimated. */
  degreesOfFreedom: number;
  intercept: Coefficient;
  slope: Coefficient;
  /** Share of the variation of y about its mean that the line explains. */
  rSquared: number;
  /** s, the standard deviation of the residuals, in the unit of y. */
  residualStandardError: number;
  meanX: number;
  /** Sxx, which sets how fast prediction intervals widen away from x̄. */
  sumSquaresX: number;
  minimumX: number;
  maximumX: number;
};
export type Prediction = { estimate: number; lower: number; upper: number };

/** Fewer points leave no degree of freedom to estimate the residual variance. */
export const MINIMUM_OBSERVATIONS = 3;
const TINY = 1e-300;

/**
 * The continued fraction of the incomplete beta function, evaluated by the modified Lentz
 * method; it converges quickly for x below (a + 1) / (a + b + 2).
 */
function betaFraction(x: number, a: number, b: number) {
  const guard = (value: number) => (Math.abs(value) < TINY ? TINY : value);
  let c = 1;
  let d = 1 / guard(1 - ((a + b) * x) / (a + 1));
  let fraction = d;
  for (let m = 1; m <= 10000; m += 1) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 / guard(1 + even * d);
    c = guard(1 + even / c);
    fraction *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / guard(1 + odd * d);
    c = guard(1 + odd / c);
    const delta = d * c;
    fraction *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return fraction;
}

/**
 * The regularized incomplete beta function I_x(a, b), from its continued fraction on
 * whichever side of the mean converges, using I_x(a, b) = 1 - I_(1-x)(b, a).
 */
export function regularizedBeta(x: number, a: number, b: number) {
  if (!(a > 0 && b > 0))
    throw new RangeError('regularizedBeta needs positive parameters');
  if (!(x > 0)) return 0;
  if (!(x < 1)) return 1;
  const front = Math.exp(
    a * Math.log(x) +
      b * Math.log1p(-x) +
      logGamma(a + b) -
      logGamma(a) -
      logGamma(b)
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betaFraction(x, a, b)) / a
    : 1 - (front * betaFraction(1 - x, b, a)) / b;
}

/** P(T > t) for t ≥ 0 and Student's t with ν degrees of freedom: ½·I_(ν/(ν+t²))(ν/2, ½). */
function upperTail(t: number, freedom: number) {
  return regularizedBeta(freedom / (freedom + t * t), freedom / 2, 0.5) / 2;
}

/** The distribution function of Student's t with `freedom` degrees of freedom. */
export function studentTCdf(t: number, freedom: number) {
  if (!(freedom > 0))
    throw new RangeError('studentTCdf needs positive degrees of freedom');
  const tail = upperTail(Math.abs(t), freedom);
  return t < 0 ? tail : 1 - tail;
}

/**
 * The quantile of Student's t: Newton steps on the upper tail, safeguarded by bisection.
 * Working with the tail keeps full precision for probabilities close to 1.
 */
export function studentTQuantile(probability: number, freedom: number) {
  if (!(probability > 0 && probability < 1) || !(freedom > 0))
    throw new RangeError(
      'studentTQuantile needs a probability in (0, 1) and positive degrees of freedom'
    );
  if (probability === 0.5) return 0;
  const tail = Math.min(probability, 1 - probability);
  const logDensityScale =
    logGamma((freedom + 1) / 2) -
    logGamma(freedom / 2) -
    0.5 * Math.log(freedom * Math.PI);
  let low = 0;
  let high = 1;
  while (upperTail(high, freedom) > tail) {
    low = high;
    high *= 2;
  }
  let t = (low + high) / 2;
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const error = upperTail(t, freedom) - tail;
    if (error > 0) low = t;
    else high = t;
    const density = Math.exp(
      logDensityScale - ((freedom + 1) / 2) * Math.log1p((t * t) / freedom)
    );
    // The tail falls as t rises, at the rate of the density.
    let next = t + error / density;
    if (!(next > low && next < high)) next = (low + high) / 2;
    const settled = Math.abs(next - t) <= 1e-14 * t;
    t = next;
    if (settled) break;
  }
  return probability < 0.5 ? -t : t;
}

function coefficient(
  estimate: number,
  standardError: number,
  freedom: number
): Coefficient {
  if (!(standardError > 0))
    return { estimate, standardError: 0, tStatistic: null, pValue: null };
  const tStatistic = estimate / standardError;
  return {
    estimate,
    standardError,
    tStatistic,
    pValue: Math.min(1, 2 * upperTail(Math.abs(tStatistic), freedom)),
  };
}

/**
 * The least-squares line through the points (xs[i], ys[i]) with its inference. Null with
 * fewer than 3 points, or when every x is the same, which leaves the slope undetermined.
 * Sums are taken about the means, which keeps large, close values accurate.
 */
export function fitLine(
  xs: readonly number[],
  ys: readonly number[]
): LinearModel | null {
  const n = xs.length;
  if (ys.length !== n) throw new RangeError('fitLine needs one y for every x');
  if (n < MINIMUM_OBSERVATIONS) return null;
  let sumX = 0;
  let sumY = 0;
  for (let index = 0; index < n; index += 1) {
    sumX += xs[index];
    sumY += ys[index];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let minimumX = Infinity;
  let maximumX = -Infinity;
  for (let index = 0; index < n; index += 1) {
    const dx = xs[index] - meanX;
    const dy = ys[index] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    minimumX = Math.min(minimumX, xs[index]);
    maximumX = Math.max(maximumX, xs[index]);
  }
  if (!(sxx > 0) || minimumX === maximumX) return null;
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  // SSE from the residuals themselves, not Syy - b₁Sxy, which cancels badly near a perfect fit.
  let squaredErrors = 0;
  for (let index = 0; index < n; index += 1)
    squaredErrors += (ys[index] - intercept - slope * xs[index]) ** 2;
  const freedom = n - 2;
  const residualStandardError = Math.sqrt(squaredErrors / freedom);
  return {
    observations: n,
    degreesOfFreedom: freedom,
    intercept: coefficient(
      intercept,
      residualStandardError * Math.sqrt(1 / n + (meanX * meanX) / sxx),
      freedom
    ),
    slope: coefficient(slope, residualStandardError / Math.sqrt(sxx), freedom),
    // Constant y is fitted exactly by the flat line, so it counts as fully explained.
    rSquared: syy > 0 ? Math.max(0, Math.min(1, 1 - squaredErrors / syy)) : 1,
    residualStandardError,
    meanX,
    sumSquaresX: sxx,
    minimumX,
    maximumX,
  };
}

/** The fitted value of a model at x. */
export function fittedValue(model: LinearModel, x: number) {
  return model.intercept.estimate + model.slope.estimate * x;
}

/** The two-sided Student t multiplier for a confidence level and a model's freedom. */
function multiplier(model: LinearModel, confidence: number) {
  if (!(confidence > 0 && confidence < 1))
    throw new RangeError('A confidence level lies between 0 and 1');
  return studentTQuantile((1 + confidence) / 2, model.degreesOfFreedom);
}

/** The interval that holds one new observation at x with probability `confidence`. */
export function predictionInterval(
  model: LinearModel,
  x: number,
  confidence: number
): Prediction {
  const estimate = fittedValue(model, x);
  const spread =
    multiplier(model, confidence) *
    model.residualStandardError *
    Math.sqrt(
      1 + 1 / model.observations + (x - model.meanX) ** 2 / model.sumSquaresX
    );
  return { estimate, lower: estimate - spread, upper: estimate + spread };
}

/**
 * The interval for the total of new observations at each of `xs`, such as the energy of
 * every day of a reporting period. The fitted total is m·ȳ + b₁·Σ(xⱼ - x̄), with variance
 * s²·(m²/n + (Σ(xⱼ - x̄))²/Sxx), and the m new errors add m·s², assuming they are
 * independent.
 */
export function totalPredictionInterval(
  model: LinearModel,
  xs: readonly number[],
  confidence: number
): Prediction {
  const m = xs.length;
  let estimate = 0;
  let offset = 0;
  for (const x of xs) {
    estimate += fittedValue(model, x);
    offset += x - model.meanX;
  }
  const spread =
    multiplier(model, confidence) *
    model.residualStandardError *
    Math.sqrt(
      m + (m * m) / model.observations + (offset * offset) / model.sumSquaresX
    );
  return { estimate, lower: estimate - spread, upper: estimate + spread };
}
