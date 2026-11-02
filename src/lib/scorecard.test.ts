import { describe, expect, it } from 'vitest';
import {
  assess,
  classifyWork,
  improving,
  metricGroups,
  percentChange,
  periodLabel,
  recentPeriods,
  scorecardMetrics,
  scorecardWindows,
  trendOf,
  type TargetBand,
} from './scorecard';

const time = (value: string) => Date.parse(value);

describe('reporting periods', () => {
  it('compares a finished month with the whole month before', () => {
    expect(
      scorecardWindows(
        'month',
        time('2026-10-15T08:00:00.000Z'),
        time('2026-11-20T00:00:00.000Z')
      )
    ).toEqual({
      current: {
        label: 'October 2026',
        since: '2026-10-01T00:00:00.000Z',
        until: '2026-10-31T23:59:59.999Z',
        periodEnd: '2026-11-01T00:00:00.000Z',
        partial: false,
      },
      previous: {
        label: 'September 2026',
        since: '2026-09-01T00:00:00.000Z',
        until: '2026-09-30T23:59:59.999Z',
        periodEnd: '2026-10-01T00:00:00.000Z',
        partial: false,
      },
    });
  });

  it('compares months of different lengths whole', () => {
    const windows = scorecardWindows(
      'month',
      time('2026-02-10T00:00:00.000Z'),
      time('2026-06-01T00:00:00.000Z')
    )!;
    expect(windows.current.until).toBe('2026-02-28T23:59:59.999Z');
    expect(windows.previous).toMatchObject({
      since: '2026-01-01T00:00:00.000Z',
      until: '2026-01-31T23:59:59.999Z',
      partial: false,
    });
  });

  it('compares a running period with the same span of the one before', () => {
    const windows = scorecardWindows(
      'month',
      time('2026-11-02T00:00:00.000Z'),
      time('2026-11-10T06:00:00.000Z')
    )!;
    expect(windows.current).toMatchObject({
      since: '2026-11-01T00:00:00.000Z',
      until: '2026-11-10T06:00:00.000Z',
      partial: true,
    });
    expect(windows.previous).toMatchObject({
      label: 'October 2026',
      since: '2026-10-01T00:00:00.000Z',
      until: '2026-10-10T06:00:00.000Z',
      partial: true,
    });
    // A longer running span than the period before covers all of it.
    const late = scorecardWindows(
      'month',
      time('2026-03-31T00:00:00.000Z'),
      time('2026-03-31T12:00:00.000Z')
    )!;
    expect(late.previous).toMatchObject({
      until: '2026-02-28T23:59:59.999Z',
      partial: false,
    });
  });

  it('works in calendar quarters across the turn of the year', () => {
    const windows = scorecardWindows(
      'quarter',
      time('2027-02-14T00:00:00.000Z'),
      time('2027-07-01T00:00:00.000Z')
    )!;
    expect(windows.current).toMatchObject({
      label: 'Q1 2027',
      since: '2027-01-01T00:00:00.000Z',
      until: '2027-03-31T23:59:59.999Z',
    });
    expect(windows.previous).toMatchObject({
      label: 'Q4 2026',
      since: '2026-10-01T00:00:00.000Z',
      until: '2026-12-31T23:59:59.999Z',
    });
    expect(periodLabel('quarter', time('2026-07-01T00:00:00.000Z'))).toBe(
      'Q3 2026'
    );
  });

  it('keeps years below 100 as they are', () => {
    expect(
      scorecardWindows(
        'quarter',
        time('0099-11-20T00:00:00.000Z'),
        time('2026-11-02T00:00:00.000Z')
      )
    ).toMatchObject({
      current: {
        label: 'Q4 99',
        since: '0099-10-01T00:00:00.000Z',
        periodEnd: '0100-01-01T00:00:00.000Z',
      },
      previous: { since: '0099-07-01T00:00:00.000Z' },
    });
  });

  it('refuses a period that has not started', () => {
    expect(
      scorecardWindows(
        'month',
        time('2026-12-01T00:00:00.000Z'),
        time('2026-11-30T23:59:59.999Z')
      )
    ).toBeNull();
    expect(
      scorecardWindows(
        'month',
        time('2026-12-01T00:00:00.000Z'),
        time('2026-12-01T00:00:00.000Z')
      )?.current
    ).toMatchObject({
      since: '2026-12-01T00:00:00.000Z',
      until: '2026-12-01T00:00:00.000Z',
    });
  });

  it('lists recent periods newest first', () => {
    const now = time('2026-11-02T00:00:00.000Z');
    expect(recentPeriods('month', now, 3)).toEqual([
      { start: '2026-11-01T00:00:00.000Z', label: 'November 2026' },
      { start: '2026-10-01T00:00:00.000Z', label: 'October 2026' },
      { start: '2026-09-01T00:00:00.000Z', label: 'September 2026' },
    ]);
    expect(recentPeriods('quarter', now, 2).map((item) => item.label)).toEqual([
      'Q4 2026',
      'Q3 2026',
    ]);
  });
});

describe('target bands and trends', () => {
  const above: TargetBand = scorecardMetrics.pmCompliance.target;
  const below: TargetBand = scorecardMetrics.reactiveWork.target;
  const range: TargetBand = scorecardMetrics.backlogWeeks.target;
  const repair: TargetBand = scorecardMetrics.mttr.target;
  const cost: TargetBand = scorecardMetrics.maintenanceCost.target;

  it('places values in the good, watch or off-target range', () => {
    expect([95, 90, 85, 80, 79.9].map((v) => assess(above, v, null))).toEqual([
      'on-target',
      'on-target',
      'watch',
      'watch',
      'off-target',
    ]);
    expect([5, 10, 15, 25].map((v) => assess(below, v, null))).toEqual([
      'on-target',
      'on-target',
      'watch',
      'off-target',
    ]);
    expect([0.5, 1.5, 3, 5, 7].map((v) => assess(range, v, null))).toEqual([
      'off-target',
      'watch',
      'on-target',
      'watch',
      'off-target',
    ]);
    expect(assess(above, null, 50)).toBe('no-data');
  });

  it('judges equipment-dependent and budget metrics by their change', () => {
    expect(assess(repair, 10.4, 10)).toBe('on-target');
    expect(assess(repair, 11.5, 10)).toBe('watch');
    expect(assess(repair, 13, 10)).toBe('off-target');
    expect(assess(repair, 6, 10)).toBe('on-target');
    expect(assess(repair, 6, null)).toBe('no-data');
    expect(assess(cost, 120, 100)).toBe('watch');
    expect(assess(cost, 70, 100)).toBe('off-target');
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(-5, -10)).toBe(50);
  });

  it('judges response time by the share that met its service-level target', () => {
    const response: TargetBand = scorecardMetrics.responseTime.target;
    expect(
      [100, 90, 85, 80, 79.9].map((v) => assess(response, 30, 2, v))
    ).toEqual(['on-target', 'on-target', 'watch', 'watch', 'off-target']);
    // Hours without a target, or no response at all, cannot be judged.
    expect(assess(response, 3, 2)).toBe('no-data');
    expect(assess(response, null, 2, 100)).toBe('no-data');
    // Faster responses are better whatever the share.
    expect(improving(response, 2, 3)).toBe(true);
  });

  it('treats changes within 1% as flat', () => {
    expect(trendOf(100.5, 100)).toBe('flat');
    expect(trendOf(102, 100)).toBe('up');
    expect(trendOf(98, 100)).toBe('down');
    expect(trendOf(0, 0)).toBe('flat');
    expect(trendOf(1, 0)).toBe('up');
    expect(trendOf(null, 1)).toBeNull();
  });

  it('says whether a metric moved the right way', () => {
    expect(improving(above, 92, 88)).toBe(true);
    expect(improving(above, 80, 88)).toBe(false);
    expect(improving(below, 8, 12)).toBe(true);
    expect(improving(repair, 12, 10)).toBe(false);
    expect(improving(above, 88, 88)).toBeNull();
    expect(improving(above, 88, null)).toBeNull();
    // Towards the target range is better from either side.
    expect(improving(range, 5, 8)).toBe(true);
    expect(improving(range, 1.5, 1)).toBe(true);
    expect(improving(range, 8, 5)).toBe(false);
    expect(improving(range, 3.5, 2.5)).toBeNull();
    // Spending more or less is not better in itself.
    expect(improving(cost, 150, 100)).toBeNull();
  });
});

describe('work classification', () => {
  // Week 41 of 2026 runs from Monday 5 October to Sunday 11 October.
  const began = '2026-10-07T08:00:00.000Z';
  const order = (
    maintenanceType: string | null,
    scheduledWeek: string | null,
    estimatedHours: number | null = 4,
    fromPlan = false
  ) =>
    classifyWork({
      maintenanceType,
      fromPlan,
      estimatedHours,
      scheduledWeek,
      beganAt: began,
    });

  it('counts preventive work, inspections and plan work as planned', () => {
    expect(order('preventive', null, null)).toBe('planned');
    expect(order('inspection', '2026-W45', null)).toBe('planned');
    expect(order('corrective', null, null, true)).toBe('planned');
    expect(order(null, null, null, true)).toBe('planned');
  });

  it('counts estimated work on the schedule of the week it began in as planned', () => {
    expect(order('corrective', '2026-W41')).toBe('planned');
    // Carried over from an earlier week: still scheduled work, done late.
    expect(order('corrective', '2026-W39')).toBe('planned');
    expect(order(null, '2026-W41')).toBe('planned');
    // Begun at the first instant of its week.
    expect(
      classifyWork({
        maintenanceType: 'corrective',
        fromPlan: false,
        estimatedHours: 1,
        scheduledWeek: '2026-W41',
        beganAt: '2026-10-05T00:00:00.000Z',
      })
    ).toBe('planned');
  });

  it('counts work that broke into the weekly schedule as reactive', () => {
    expect(order('corrective', null)).toBe('reactive');
    expect(order(null, null, null)).toBe('reactive');
    // Scheduled for a later week but begun now.
    expect(order('corrective', '2026-W42')).toBe('reactive');
    expect(
      classifyWork({
        maintenanceType: 'corrective',
        fromPlan: false,
        estimatedHours: 1,
        scheduledWeek: '2026-W41',
        beganAt: '2026-10-04T23:59:59.999Z',
      })
    ).toBe('reactive');
  });

  it('leaves scheduled work without an estimate out of both', () => {
    expect(order('corrective', '2026-W41', null)).toBe('unestimated');
  });
});

it('defines every metric in a known group with a watch range around its good one', () => {
  const groups = metricGroups.map((group) => group.key);
  for (const metric of Object.values(scorecardMetrics)) {
    expect(groups).toContain(metric.group);
    const { good, watch }: TargetBand = metric.target;
    expect(watch.min ?? -Infinity).toBeLessThanOrEqual(good.min ?? -Infinity);
    expect(watch.max ?? Infinity).toBeGreaterThanOrEqual(good.max ?? Infinity);
  }
});
