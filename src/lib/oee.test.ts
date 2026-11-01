import { describe, expect, it } from 'vitest';
import {
  combineRuns,
  downtimePareto,
  MAXIMUM_RUN_MINUTES,
  runIssue,
  UNCLASSIFIED_DOWNTIME,
  type RunWindow,
} from './oee';

const shift = {
  plannedMinutes: 480,
  downtimeMinutes: 60,
  idealCycleSeconds: 30,
  totalCount: 700,
  goodCount: 665,
};
const now = Date.parse('2026-11-01T12:00:00.000Z');
const window: RunWindow = {
  ...shift,
  startedAt: '2026-11-01T02:00:00.000Z',
  endedAt: '2026-11-01T10:00:00.000Z',
  downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
};

describe('single-run OEE', () => {
  it('splits planned time into losses and fully productive time', () => {
    const result = combineRuns([shift]);
    expect(result).toEqual({
      plannedMinutes: 480,
      runMinutes: 420,
      fullyProductiveMinutes: 332.5,
      totalCount: 700,
      goodCount: 665,
      availabilityPercent: 87.5,
      performancePercent: 83.33,
      qualityPercent: 95,
      oeePercent: 69.27,
      losses: {
        availabilityMinutes: 60,
        performanceMinutes: 70,
        qualityMinutes: 17.5,
      },
    });
    const { losses } = result;
    expect(
      losses.availabilityMinutes +
        losses.performanceMinutes +
        losses.qualityMinutes +
        result.fullyProductiveMinutes
    ).toBe(result.plannedMinutes);
  });

  it('reports undefined ratios instead of dividing by zero', () => {
    expect(
      combineRuns([
        { ...shift, downtimeMinutes: 480, totalCount: 0, goodCount: 0 },
      ])
    ).toMatchObject({
      runMinutes: 0,
      availabilityPercent: 0,
      performancePercent: null,
      qualityPercent: null,
      oeePercent: 0,
    });
    expect(combineRuns([])).toMatchObject({
      plannedMinutes: 0,
      availabilityPercent: null,
      oeePercent: null,
      losses: {
        availabilityMinutes: 0,
        performanceMinutes: 0,
        qualityMinutes: 0,
      },
    });
  });
});

describe('combined OEE', () => {
  it('weights runs by time so A x P x Q equals OEE across cycle times', () => {
    const second = {
      plannedMinutes: 240,
      downtimeMinutes: 0,
      idealCycleSeconds: 60,
      totalCount: 200,
      goodCount: 200,
    };
    const result = combineRuns([shift, second]);
    expect(result).toMatchObject({
      plannedMinutes: 720,
      runMinutes: 660,
      fullyProductiveMinutes: 532.5,
      totalCount: 900,
      goodCount: 865,
      availabilityPercent: 91.67,
      performancePercent: 83.33,
      qualityPercent: 96.82,
      oeePercent: 73.96,
    });
    const product = (660 / 720) * (550 / 660) * (532.5 / 550) * 100;
    expect(product).toBeCloseTo(532.5 / 7.2, 9);
  });
});

describe('run validation', () => {
  it('accepts a coherent run, including boundaries', () => {
    expect(runIssue(window, now)).toBeNull();
    expect(
      runIssue(
        {
          ...window,
          plannedMinutes: 480,
          downtimeMinutes: 480,
          downtimeReasons: [{ reason: 'Breakdown', minutes: 480 }],
          totalCount: 0,
          goodCount: 0,
        },
        now
      )
    ).toBeNull();
    expect(
      runIssue({ ...window, totalCount: 840, goodCount: 840 }, now)
    ).toBeNull();
    expect(
      runIssue(
        { ...window, endedAt: new Date(now + 300000).toISOString() },
        now
      )
    ).toBeNull();
  });

  it.each([
    [{ endedAt: '2026-11-01T02:00:00.000Z' }, 'end after it starts'],
    [{ endedAt: 'not a date' }, 'end after it starts'],
    [
      {
        startedAt: new Date(
          now - (MAXIMUM_RUN_MINUTES + 1) * 60000
        ).toISOString(),
        endedAt: new Date(now).toISOString(),
      },
      'at most seven days',
    ],
    [
      { endedAt: new Date(now + 300001).toISOString() },
      'five minutes in the future',
    ],
    [{ plannedMinutes: 481 }, 'cannot exceed the run duration'],
    [{ downtimeMinutes: 481 }, 'Downtime cannot exceed'],
    [
      {
        downtimeReasons: [
          { reason: 'A', minutes: 40 },
          { reason: 'B', minutes: 21 },
        ],
      },
      'add up to more than the downtime',
    ],
    [{ goodCount: 701 }, 'Good units cannot exceed'],
    [{ totalCount: 841 }, 'need more time than the run had'],
  ] as [Partial<RunWindow>, string][])('rejects %o', (change, message) => {
    expect(runIssue({ ...window, ...change }, now)).toContain(message);
  });
});

describe('downtime Pareto', () => {
  it('ranks reasons, adds unexplained downtime and accumulates percentages', () => {
    expect(
      downtimePareto([
        {
          downtimeMinutes: 60,
          downtimeReasons: [
            { reason: 'Jam', minutes: 10 },
            { reason: 'Changeover', minutes: 30 },
          ],
        },
        {
          downtimeMinutes: 50,
          downtimeReasons: [
            { reason: 'Jam', minutes: 25 },
            { reason: 'Changeover', minutes: 5 },
            { reason: 'Idle', minutes: 0 },
          ],
        },
        { downtimeMinutes: 0, downtimeReasons: [] },
      ])
    ).toEqual([
      {
        reason: UNCLASSIFIED_DOWNTIME,
        minutes: 40,
        percent: 36.36,
        cumulativePercent: 36.36,
      },
      {
        reason: 'Changeover',
        minutes: 35,
        percent: 31.82,
        cumulativePercent: 68.18,
      },
      { reason: 'Jam', minutes: 35, percent: 31.82, cumulativePercent: 100 },
    ]);
  });

  it('merges an explicit unclassified reason and returns nothing without downtime', () => {
    expect(
      downtimePareto([
        {
          downtimeMinutes: 30,
          downtimeReasons: [{ reason: UNCLASSIFIED_DOWNTIME, minutes: 10 }],
        },
      ])
    ).toEqual([
      {
        reason: UNCLASSIFIED_DOWNTIME,
        minutes: 30,
        percent: 100,
        cumulativePercent: 100,
      },
    ]);
    expect(
      downtimePareto([{ downtimeMinutes: 0, downtimeReasons: [] }])
    ).toEqual([]);
  });
});
