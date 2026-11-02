/**
 * ISO 8601 weeks such as `2026-W46`: weeks start on Monday, and week 1 is the week that
 * holds the year's first Thursday. Weeks are counted in UTC, like every server time.
 */
const DAY = 86400000;
const WEEK = 7 * DAY;
const PATTERN = /^([1-9]\d{3})-W(\d{2})$/;

/** Monday 00:00 UTC of the week that contains `time`. */
function monday(time: number) {
  const days = Math.floor(time / DAY);
  // 1 January 1970 was a Thursday, three days after a Monday.
  return (days - ((((days + 3) % 7) + 7) % 7)) * DAY;
}

/** Monday of week 1, the week that always holds 4 January. */
function firstMonday(year: number) {
  return monday(new Date(0).setUTCFullYear(year, 0, 4));
}

/** The ISO week that contains `time`, for example `2026-W46`. */
export function isoWeekOf(time: number) {
  const start = monday(time);
  // The week belongs to the year its Thursday falls in.
  const year = new Date(start + 3 * DAY).getUTCFullYear();
  const week = (start - firstMonday(year)) / WEEK + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Monday 00:00 UTC of an ISO week, or null when there is no such week (2026-W53). */
export function weekStart(week: string) {
  const match = PATTERN.exec(week);
  if (!match) return null;
  const start = firstMonday(Number(match[1])) + (Number(match[2]) - 1) * WEEK;
  return isoWeekOf(start) === week ? start : null;
}

export function isIsoWeek(value: string) {
  return weekStart(value) !== null;
}

/** The week `count` weeks after (or, when negative, before) an ISO week. */
export function addWeeks(week: string, count: number) {
  const start = weekStart(week);
  if (start === null) throw new RangeError(`${week} is not an ISO week.`);
  return isoWeekOf(start + count * WEEK);
}
