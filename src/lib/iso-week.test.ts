import { describe, expect, it } from 'vitest';
import { addWeeks, isIsoWeek, isoWeekOf, weekStart } from './iso-week';

const at = (value: string) => Date.parse(value);

describe('ISO weeks', () => {
  it('names the week of a time, from Monday 00:00 to Sunday 23:59 UTC', () => {
    expect(isoWeekOf(at('2026-10-26T00:00:00.000Z'))).toBe('2026-W44');
    expect(isoWeekOf(at('2026-11-01T23:59:59.999Z'))).toBe('2026-W44');
    expect(isoWeekOf(at('2026-11-02T00:00:00.000Z'))).toBe('2026-W45');
    expect(isoWeekOf(at('1970-01-01T00:00:00.000Z'))).toBe('1970-W01');
    expect(isoWeekOf(at('1969-12-28T12:00:00.000Z'))).toBe('1969-W52');
  });

  it('gives days around New Year to the year their Thursday falls in', () => {
    // 1 January 2027 is a Friday, so it ends the last week of 2026, which has 53 weeks.
    expect(isoWeekOf(at('2027-01-01T08:00:00.000Z'))).toBe('2026-W53');
    expect(isoWeekOf(at('2027-01-04T00:00:00.000Z'))).toBe('2027-W01');
    // 29 December 2025 is a Monday whose Thursday is 1 January 2026.
    expect(isoWeekOf(at('2025-12-29T00:00:00.000Z'))).toBe('2026-W01');
    expect(isoWeekOf(at('2025-12-28T23:59:59.999Z'))).toBe('2025-W52');
  });

  it('starts each week on its Monday and rejects weeks that do not exist', () => {
    expect(weekStart('2026-W46')).toBe(at('2026-11-09T00:00:00.000Z'));
    expect(weekStart('2026-W01')).toBe(at('2025-12-29T00:00:00.000Z'));
    expect(weekStart('2026-W53')).toBe(at('2026-12-28T00:00:00.000Z'));
    for (const value of [
      '2025-W53',
      '2026-W00',
      '2026-W54',
      '2026-W5',
      '2026W46',
      '0999-W10',
      ' 2026-W46',
    ]) {
      expect(weekStart(value), value).toBeNull();
      expect(isIsoWeek(value), value).toBe(false);
    }
    expect(isIsoWeek('2020-W53')).toBe(true);
  });

  it('counts weeks forward and back across years', () => {
    expect(addWeeks('2026-W44', 0)).toBe('2026-W44');
    expect(addWeeks('2026-W52', 1)).toBe('2026-W53');
    expect(addWeeks('2026-W53', 1)).toBe('2027-W01');
    expect(addWeeks('2027-W02', -3)).toBe('2026-W52');
    expect(addWeeks('2026-W44', 52)).toBe('2027-W43');
    expect(() => addWeeks('2025-W53', 1)).toThrow(RangeError);
  });
});
