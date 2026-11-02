import type { DatabaseSync } from 'node:sqlite';
import type { ActingRole } from '../teams';
import { checks } from './checks';
import { readFacts } from './facts';

const severities = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof severities)[number];
export type PostureFinding = {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  count: number;
  remediation: string;
};
export type PostureGrade = 'A' | 'B' | 'C' | 'D' | 'F';
export type PostureReport = {
  score: number;
  grade: PostureGrade;
  checkedAt: string;
  findings: PostureFinding[];
  passed: string[];
};

/** Points each finding costs, and the most one severity can cost in total. */
const PENALTIES: Record<Severity, { each: number; cap: number }> = {
  critical: { each: 40, cap: 80 },
  high: { each: 20, cap: 40 },
  medium: { each: 10, cap: 30 },
  low: { each: 3, cap: 10 },
};
const GRADES: [number, PostureGrade][] = [
  [90, 'A'],
  [75, 'B'],
  [60, 'C'],
  [40, 'D'],
];

export function postureScore(findings: { severity: Severity }[]) {
  const penalty = severities.reduce((total, severity) => {
    const { each, cap } = PENALTIES[severity];
    const count = findings.filter(
      (finding) => finding.severity === severity
    ).length;
    return total + Math.min(cap, each * count);
  }, 0);
  return Math.max(0, 100 - penalty);
}
export function postureGrade(score: number): PostureGrade {
  return GRADES.find(([minimum]) => score >= minimum)?.[1] ?? 'F';
}

/**
 * Review the workspace owned by `ownerId` for its owner or an admin. Findings are ranked
 * by severity, then by how many things they affect; `passed` lists the clean checks. An
 * admin's report leaves out the owner-only checks and the owner's two-factor seeds.
 */
export function securityPosture(
  db: DatabaseSync,
  ownerId: string,
  role: ActingRole,
  now = Date.now()
): PostureReport {
  const facts = readFacts(db, ownerId, role === 'owner', now);
  const findings: PostureFinding[] = [];
  const passed: string[] = [];
  for (const check of checks) {
    if (check.ownerOnly && role !== 'owner') continue;
    const outcome = check.evaluate(facts);
    if (outcome)
      findings.push({
        id: check.id,
        severity: check.severity,
        title: check.title,
        ...outcome,
      });
    else passed.push(check.id);
  }
  findings.sort(
    (a, b) =>
      severities.indexOf(a.severity) - severities.indexOf(b.severity) ||
      b.count - a.count
  );
  const score = postureScore(findings);
  return {
    score,
    grade: postureGrade(score),
    checkedAt: new Date(now).toISOString(),
    findings,
    passed,
  };
}
