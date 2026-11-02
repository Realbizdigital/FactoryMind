// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isoWeekOf } from '@/lib/iso-week';
import { assetHealth, HEALTH_METRIC_LIMIT } from './operations';
import { ANOMALY_SAMPLE_LIMIT } from './telemetry-anomalies';
import {
  ago,
  alert,
  asset,
  component,
  DAY,
  fixture,
  MINUTE,
  NOW,
  order,
  samples,
  setupAssetHealthFixture,
  summary,
} from './asset-health.fixtures';

setupAssetHealthFixture();

describe('one asset', () => {
  it('reads alerts, failures, preventive work and open work as they stood now and 30 days ago', () => {
    const pump = asset('Pump');
    // Failures 200 and 25 days ago, a preventive replacement in between.
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 200,
      completedDaysAgo: 199,
    });
    order(pump, {
      type: 'preventive',
      status: 'completed',
      createdDaysAgo: 50,
      dueDaysAgo: 40,
      startedDaysAgo: 41,
      completedDaysAgo: 41,
    });
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 25,
      completedDaysAgo: 24,
    });
    order(pump, {
      type: 'inspection',
      status: 'open',
      createdDaysAgo: 10,
      dueDaysAgo: 5,
    });
    order(pump, {
      type: 'corrective',
      status: 'in_progress',
      createdDaysAgo: 35,
    });
    alert(pump, { severity: 'warning', openedDaysAgo: 10 });

    const health = assetHealth(fixture.db, fixture.alice.id, pump, NOW);
    expect(summary(health)).toEqual([
      ['alerts', 80, '1 warning alert active.'],
      ['anomalies', null, 'Too few readings in the last 7 days to screen.'],
      [
        'failures',
        48,
        '2 failures in the last 365 days (2 a year of service), the last reported 25 days ago.',
      ],
      [
        'preventive',
        35,
        '1 of 2 orders due in the last 90 days done on time; 1 overdue by 5 days.',
      ],
      ['backlog', 67, '2 open work orders, the oldest opened 35 days ago.'],
      ['freshness', null, 'No telemetry reported yet.'],
    ]);
    expect(component(health, 'alerts').effectiveWeight).toBe(33.3);
    expect(health).toMatchObject({
      asOf: new Date(NOW).toISOString(),
      comparedWith: ago(30),
      score: 60,
      band: 'watch',
      cappedBy: null,
      // 30 days ago: no alert, one failure 170 days old, the preventive order on time
      // and the open order five days old.
      trend: { previousScore: 95, change: -35, direction: 'worsening' },
    });
    expect(health.asset).toMatchObject({ id: pump, name: 'Pump' });
  });

  it('charges open work past a service-level target or its scheduled week', () => {
    const pump = asset('Pump');
    const open = { type: 'corrective', status: 'open' };
    const started = { type: 'corrective', status: 'in_progress' };
    // Not started a day after its response was due.
    order(pump, { ...open, createdDaysAgo: 2, responseDueDaysAgo: 1 });
    // Started a day late: the response was missed even though work is under way.
    order(pump, {
      ...started,
      createdDaysAgo: 3,
      responseDueDaysAgo: 2,
      respondedDaysAgo: 1,
    });
    // Started in time, with its resolution not due yet.
    order(pump, {
      ...started,
      createdDaysAgo: 3,
      responseDueDaysAgo: 2.5,
      respondedDaysAgo: 2.9,
      resolutionDueDaysAgo: -2,
    });
    order(pump, {
      ...open,
      createdDaysAgo: 5,
      week: isoWeekOf(NOW - 14 * DAY),
    });
    order(pump, { ...open, createdDaysAgo: 1, week: isoWeekOf(NOW) });
    const health = assetHealth(fixture.db, fixture.alice.id, pump, NOW);
    // 25 x 14 / 30 for the ages, 2 x 20 for the breaches and 10 for the missed week.
    expect(component(health, 'backlog')).toMatchObject({
      value: 38,
      driver:
        '5 open work orders, the oldest opened 5 days ago; 2 past their service-level targets; 1 still open after its scheduled week.',
    });
    // Work completed late is history, not open work, so it charges nothing here.
    order(pump, {
      type: 'corrective',
      status: 'completed',
      createdDaysAgo: 4,
      completedDaysAgo: 0.5,
      resolutionDueDaysAgo: 3,
    });
    expect(
      component(assetHealth(fixture.db, fixture.alice.id, pump, NOW), 'backlog')
        .value
    ).toBe(38);
  });

  it('screens recent readings and rates their freshness', () => {
    const fan = asset('Fan');
    const vibration = Array.from({ length: 48 }, (_, index) => ({
      vibration: index === 10 || index === 20 ? 9 : 1 + (index % 5) / 10,
      mode: 'auto',
      ...(index < 10 ? { temperature: 40 } : {}),
    }));
    samples(fan, vibration, 3);
    // Older spikes fall outside the seven-day window.
    samples(
      fan,
      Array.from({ length: 30 }, () => ({ vibration: 50 })),
      240
    );
    const health = assetHealth(fixture.db, fixture.alice.id, fan, NOW);
    expect(component(health, 'anomalies')).toMatchObject({
      value: 58,
      driver: 'vibration: 2 of 48 readings unusual (4.2%) in the last 7 days.',
    });
    expect(component(health, 'freshness')).toMatchObject({
      value: 91,
      driver: 'Last reading 3 hours ago.',
    });
    // Nothing had been reported 30 days ago, so both components were left out then.
    expect(health.trend).toMatchObject({ previousScore: 100 });
  });

  it('screens the newest samples of the window, as many as the anomaly endpoint reads', () => {
    const fan = asset('Fan');
    // The ten oldest samples, all spikes, fall beyond the limit.
    const readings = Array.from(
      { length: ANOMALY_SAMPLE_LIMIT + 10 },
      (_, index) => ({ vibration: index < 10 ? 9 : 1 + (index % 5) / 10 })
    );
    samples(fan, readings, 0, MINUTE);
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, fan, NOW),
        'anomalies'
      )
    ).toMatchObject({
      value: 100,
      driver: 'No unusual readings among 5,000 readings in the last 7 days.',
    });
  });

  it('stops screening at an older sample that names more metrics than the limit', () => {
    const press = asset('Press');
    const set = (prefix: string) =>
      Object.fromEntries(
        Array.from({ length: HEALTH_METRIC_LIMIT / 2 }, (_, k) => [
          prefix + k,
          1,
        ])
      );
    // A sensor alternating two full sets of readings is screened whole.
    samples(
      press,
      Array.from({ length: 60 }, (_, index) => set(index % 2 ? 'a' : 'b')),
      0,
      MINUTE
    );
    // Older samples add one metric too many: neither it nor their other readings count.
    samples(
      press,
      Array.from({ length: 30 }, (_, index) => ({
        a0: 1,
        spiky: index % 10 ? 1 : 50,
      })),
      1
    );
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, press, NOW),
        'anomalies'
      )
    ).toMatchObject({
      value: 100,
      driver: 'No unusual readings among 3,840 readings in the last 7 days.',
    });
  });

  it('leaves freshness out for assets that are not active', () => {
    const spare = asset('Spare', { status: 'offline' });
    samples(spare, [{ vibration: 1 }], 100);
    expect(
      component(
        assetHealth(fixture.db, fixture.alice.id, spare, NOW),
        'freshness'
      )
    ).toMatchObject({
      applies: false,
      driver: 'Not active, so no telemetry is expected.',
    });
  });

  it('replays acknowledgement, resolution and cancellation at the earlier instant', () => {
    const press = asset('Press');
    alert(press, {
      severity: 'critical',
      openedDaysAgo: 40,
      acknowledgedDaysAgo: 35,
      resolvedDaysAgo: 10,
    });
    alert(press, {
      severity: 'warning',
      openedDaysAgo: 40,
      resolvedDaysAgo: 31,
    });
    alert(press, { severity: 'critical', openedDaysAgo: 2 });
    order(press, {
      type: 'corrective',
      status: 'cancelled',
      createdDaysAgo: 40,
      updatedDaysAgo: 5,
    });
    const health = assetHealth(fixture.db, fixture.alice.id, press, NOW);
    expect(component(health, 'alerts').driver).toBe('1 critical alert active.');
    expect(component(health, 'backlog').driver).toBe('No open work orders.');
    expect(health).toMatchObject({
      score: 59,
      band: 'poor',
      cappedBy:
        'An unacknowledged critical alert holds the index at 59 or below.',
    });
    // Then: the acknowledged critical alert (75) and the cancelled order open 10 days.
    // (75 x 25 + 100 x 20 + 92 x 15) / 60 = 87.6
    expect(health.trend).toEqual({
      previousScore: 88,
      change: -29,
      direction: 'worsening',
    });
  });

  it('has no trend for an asset registered within 30 days, and hides other accounts', () => {
    const fresh = asset('New', { createdDaysAgo: 3 });
    expect(
      assetHealth(fixture.db, fixture.alice.id, fresh, NOW).trend
    ).toBeNull();
    const foreign = asset('Foreign', { userId: fixture.bob.id });
    expect(() =>
      assetHealth(fixture.db, fixture.alice.id, foreign, NOW)
    ).toThrow(expect.objectContaining({ status: 404 }));
  });
});
