/**
 * The value of one named reading in a telemetry sample. Only the sample's own numeric
 * properties count: a metric named after a built-in property such as `constructor` or
 * `toString` must read as absent, not as the inherited function.
 */
export function readingOf(readings: Record<string, number>, metric: string) {
  if (!Object.hasOwn(readings, metric)) return undefined;
  const value = readings[metric];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}
