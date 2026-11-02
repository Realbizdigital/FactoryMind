/**
 * Asset criticality: how badly a failure of an asset would hurt, and how likely one is.
 *
 * - Each consequence area is scored from 1 (negligible) to 5 (catastrophic), and the
 *   likelihood of a failure from 1 (rare) to 5 (almost certain).
 * - Risk is the worst consequence times the likelihood, from 1 to 25. An asset that could
 *   hurt someone is as critical as its safety score says, whatever its other scores are.
 * - Risk sorts assets into class A (15 and above), B (8 to 14) and C (below 8), and each
 *   class sets the priority new work on the asset takes when nobody chooses one.
 *
 * Migration 24 derives the same risk and class in the database, so filters and reports
 * never disagree with what the API shows; a test holds the two together.
 */
export const consequenceAreas = [
  'safety',
  'environment',
  'production',
  'cost',
] as const;
export type ConsequenceArea = (typeof consequenceAreas)[number];
export type CriticalityScores = Record<ConsequenceArea | 'likelihood', number>;

export const riskClasses = ['A', 'B', 'C'] as const;
export type RiskClass = (typeof riskClasses)[number];
/** The lowest risk in each class. */
export const classMinimumRisk: Record<RiskClass, number> = {
  A: 15,
  B: 8,
  C: 1,
};
/** The priority new work on an asset takes from its class when none is given. */
export const classPriority: Record<RiskClass, 'high' | 'medium' | 'low'> = {
  A: 'high',
  B: 'medium',
  C: 'low',
};

export function riskClassOf(riskScore: number): RiskClass {
  return riskScore >= classMinimumRisk.A
    ? 'A'
    : riskScore >= classMinimumRisk.B
      ? 'B'
      : 'C';
}

export function assessRisk(scores: CriticalityScores) {
  const consequence = Math.max(...consequenceAreas.map((area) => scores[area]));
  const riskScore = consequence * scores.likelihood;
  return { consequence, riskScore, riskClass: riskClassOf(riskScore) };
}
