import type { MetricKey } from '@/lib/scorecard';

export const HOUR = 3600000;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;
export const YEAR = 365.25 * DAY;
/** Stock within this distance of zero is none. */
export const EPSILON = 1e-9;

export type Span = { since: string; until: string; from: number; to: number };
export type Reading = {
  value: number | null;
  facts: Record<string, number | null>;
  /** Why the value is missing. */
  note?: string;
  /** For bands on targets: the percentage of the work measured that met its target. */
  withinTarget?: number | null;
};
export type Readings = Record<MetricKey, Reading>;

export const round = (value: number | null) =>
  value === null ? null : Math.round(value * 100) / 100;
export const percent = (part: number, whole: number) =>
  whole > 0 ? (part / whole) * 100 : null;
export const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}
export function reading(
  value: number | null,
  facts: Record<string, number | null>,
  note?: string
): Reading {
  return {
    value: round(value),
    facts: Object.fromEntries(
      Object.entries(facts).map(([key, fact]) => [key, round(fact)])
    ),
    ...(value === null ? { note } : {}),
  };
}
export const text = (value: unknown) => (value === null ? null : String(value));
