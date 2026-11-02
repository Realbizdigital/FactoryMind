import { describe, expect, it } from 'vitest';
import {
  HEALTH_BANDS,
  HEALTH_COMPONENTS,
  HEALTH_WEIGHTS,
  healthBand,
  healthIndex,
  healthTrend,
  mainDriver,
  scoreAlerts,
  scoreAnomalies,
  scoreBacklog,
  scoreFailures,
  scoreFreshness,
  scorePreventive,
  type HealthFacts,
} from './asset-health';

const DAY_HOURS = 24;
const healthy: HealthFacts = {
  alerts: {
    critical: 0,
    warning: 0,
    acknowledgedCritical: 0,
    acknowledgedWarning: 0,
  },
  anomalies: [{ metric: 'vibration', readings: 400, unusual: 0 }],
  failures: {
    failures: 0,
    exposureHours: 365 * 24,
    daysSinceLastFailure: null,
  },
  preventive: { due: 4, onTime: 4, overdue: 0, mostOverdueDays: 0 },
  backlog: { ages: [], breached: 0, missedWeek: 0 },
  freshness: { monitored: true, hoursSinceLastReading: 0.2 },
};
const facts = (changes: Partial<HealthFacts>): HealthFacts => ({
  ...healthy,
  ...changes,
});
const component = (index: ReturnType<typeof healthIndex>, key: string) =>
  index.components.find((entry) => entry.key === key)!;

describe('the documented weights and bands', () => {
  it('weighs six components to 100 and bands scores at 80, 60 and 40', () => {
    expect(HEALTH_COMPONENTS).toEqual([
      'alerts',
      'anomalies',
      'failures',
      'preventive',
      'backlog',
      'freshness',
    ]);
    expect(HEALTH_WEIGHTS).toEqual({
      alerts: 25,
      anomalies: 15,
      failures: 20,
      preventive: 15,
      backlog: 15,
      freshness: 10,
    });
    expect(
      Object.values(HEALTH_WEIGHTS).reduce((sum, value) => sum + value, 0)
    ).toBe(100);
    expect(HEALTH_BANDS.map((entry) => entry.minimum)).toEqual([80, 60, 40, 0]);
    expect([100, 80, 79, 60, 59, 40, 39, 0].map(healthBand)).toEqual([
      'good',
      'good',
      'watch',
      'watch',
      'poor',
      'poor',
      'critical',
      'critical',
    ]);
  });

  it('scores an asset with nothing calling for attention 100', () => {
    const index = healthIndex(healthy);
    expect(index).toMatchObject({ score: 100, band: 'good', cappedBy: null });
    expect(index.components.map((entry) => entry.contribution)).toEqual([
      25, 15, 20, 15, 15, 10,
    ]);
    expect(mainDriver(index)).toBeNull();
  });
});

describe('components', () => {
  it('charges 50 points a critical and 20 a warning alert, half once acknowledged', () => {
    const alerts = (changes: Partial<HealthFacts['alerts']>) =>
      scoreAlerts({ ...healthy.alerts, ...changes });
    expect(alerts({})).toEqual({ value: 100, driver: 'No active alerts.' });
    expect(alerts({ warning: 1 })).toEqual({
      value: 80,
      driver: '1 warning alert active.',
    });
    expect(
      alerts({ critical: 1, warning: 2, acknowledgedCritical: 1 })
    ).toEqual({
      value: 35,
      driver: '1 critical and 2 warning alerts active, 1 acknowledged.',
    });
    expect(alerts({ warning: 2, acknowledgedWarning: 2 }).value).toBe(80);
    expect(alerts({ critical: 3 }).value).toBe(0);
  });

  it('rates unusual readings by the worst metric, 10% unusual scoring 0', () => {
    expect(scoreAnomalies([])).toEqual({
      value: null,
      driver: 'Too few readings in the last 7 days to screen.',
    });
    expect(
      scoreAnomalies([
        { metric: 'temperature', readings: 1000, unusual: 0 },
        { metric: 'pressure', readings: 200, unusual: 0 },
      ])
    ).toEqual({
      value: 100,
      driver: 'No unusual readings among 1,200 readings in the last 7 days.',
    });
    expect(
      scoreAnomalies([
        { metric: 'temperature', readings: 1000, unusual: 10 },
        { metric: 'vibration', readings: 200, unusual: 10 },
        { metric: 'current', readings: 100, unusual: 5 },
      ])
    ).toEqual({
      value: 50,
      driver: 'current: 5 of 100 readings unusual (5%) in the last 7 days.',
    });
    expect(
      scoreAnomalies([{ metric: 'flow', readings: 30, unusual: 6 }]).value
    ).toBe(0);
  });

  it('charges 15 points a failure a year of service and up to 30 for a recent one', () => {
    expect(scoreFailures(healthy.failures)).toEqual({
      value: 100,
      driver: 'No failures in the last 365 days.',
    });
    expect(
      scoreFailures({
        failures: 1,
        exposureHours: 365 * DAY_HOURS,
        daysSinceLastFailure: 200,
      })
    ).toEqual({
      value: 85,
      driver:
        '1 failure in the last 365 days (1 a year of service), the last reported 200 days ago.',
    });
    // 45 days ago is half the recent window: 30 + 15 points.
    expect(
      scoreFailures({
        failures: 2,
        exposureHours: 365 * DAY_HOURS,
        daysSinceLastFailure: 45,
      }).value
    ).toBe(55);
    // Thirty days of service count as ninety: 4.1 a year, failed today.
    expect(
      scoreFailures({
        failures: 1,
        exposureHours: 30 * DAY_HOURS,
        daysSinceLastFailure: 0.2,
      })
    ).toEqual({
      value: 9,
      driver:
        '1 failure in the last 365 days (4.1 a year of service), the last reported today.',
    });
    expect(
      scoreFailures({
        failures: 10,
        exposureHours: 365 * DAY_HOURS,
        daysSinceLastFailure: null,
      })
    ).toEqual({
      value: 30,
      driver: '10 failures in the last 365 days (10 a year of service).',
    });
  });

  it('scores preventive compliance less 15 points an overdue order', () => {
    expect(
      scorePreventive({ due: 0, onTime: 0, overdue: 0, mostOverdueDays: 0 })
    ).toEqual({
      value: null,
      driver: 'No preventive work due in the last 90 days.',
    });
    expect(
      scorePreventive({ due: 10, onTime: 9, overdue: 1, mostOverdueDays: 5.5 })
    ).toEqual({
      value: 75,
      driver:
        '9 of 10 orders due in the last 90 days done on time; 1 overdue by 5 days.',
    });
    expect(
      scorePreventive({ due: 0, onTime: 0, overdue: 2, mostOverdueDays: 0.5 })
    ).toEqual({
      value: 70,
      driver: '2 overdue, the most by less than a day.',
    });
    expect(
      scorePreventive({ due: 3, onTime: 0, overdue: 3, mostOverdueDays: 40 })
        .value
    ).toBe(0);
  });

  it('charges each open order up to 25 points as it ages to 30 days', () => {
    expect(scoreBacklog({ ages: [], breached: 0, missedWeek: 0 })).toEqual({
      value: 100,
      driver: 'No open work orders.',
    });
    expect(
      scoreBacklog({ ages: [45, 15, 0.5], breached: 0, missedWeek: 0 })
    ).toEqual({
      value: 62,
      driver: '3 open work orders, the oldest opened 45 days ago.',
    });
    expect(
      scoreBacklog({ ages: [0.1], breached: 0, missedWeek: 0 }).driver
    ).toBe('1 open work order, the oldest opened today.');
    expect(
      scoreBacklog({ ages: [30, 31, 60, 90, 1], breached: 0, missedWeek: 0 })
        .value
    ).toBe(0);
  });

  it('charges open work for missed service levels and scheduled weeks', () => {
    // 2.5 + 0.8 for the ages, 20 for the breach and 10 for the missed week.
    expect(scoreBacklog({ ages: [3, 1], breached: 1, missedWeek: 1 })).toEqual({
      value: 67,
      driver:
        '2 open work orders, the oldest opened 3 days ago; 1 past its service-level target; 1 still open after its scheduled week.',
    });
    expect(
      scoreBacklog({ ages: [0.5, 0.5, 0.5], breached: 3, missedWeek: 2 })
    ).toEqual({
      value: 19,
      driver:
        '3 open work orders, the oldest opened today; 3 past their service-level targets; 2 still open after their scheduled weeks.',
    });
    expect(
      scoreBacklog({ ages: [10], breached: 0, missedWeek: 1 }).driver
    ).toBe(
      '1 open work order, the oldest opened 10 days ago; 1 still open after its scheduled week.'
    );
  });

  it('scores telemetry fresh within an hour and stale at a day, only for active assets', () => {
    const fresh = (hours: number | null, monitored = true) =>
      scoreFreshness({ monitored, hoursSinceLastReading: hours });
    expect(fresh(0.5)).toEqual({
      value: 100,
      driver: 'Last reading less than an hour ago.',
    });
    expect(fresh(1).value).toBe(100);
    expect(fresh(12.5)).toEqual({
      value: 50,
      driver: 'Last reading 12 hours ago.',
    });
    expect(fresh(30)).toEqual({
      value: 0,
      driver: 'Last reading 30 hours ago.',
    });
    expect(fresh(72).driver).toBe('Last reading 3 days ago.');
    expect(fresh(null)).toEqual({
      value: null,
      driver: 'No telemetry reported yet.',
    });
    expect(fresh(500, false)).toEqual({
      value: null,
      driver: 'Not active, so no telemetry is expected.',
    });
  });
});

describe('the index', () => {
  it('shares the weight of components without data among the rest', () => {
    const index = healthIndex(
      facts({
        anomalies: [],
        preventive: { due: 0, onTime: 0, overdue: 0, mostOverdueDays: 0 },
        backlog: { ages: [30, 30], breached: 0, missedWeek: 0 },
        freshness: { monitored: true, hoursSinceLastReading: null },
      })
    );
    expect(
      index.components.map((entry) => [
        entry.key,
        entry.applies,
        entry.effectiveWeight,
      ])
    ).toEqual([
      ['alerts', true, 41.7],
      ['anomalies', false, 0],
      ['failures', true, 33.3],
      ['preventive', false, 0],
      ['backlog', true, 25],
      ['freshness', false, 0],
    ]);
    expect(component(index, 'backlog')).toMatchObject({
      value: 50,
      contribution: 12.5,
    });
    // 41.67 + 33.33 + 12.5
    expect(index.score).toBe(88);
    expect(mainDriver(index)).toEqual({
      key: 'backlog',
      driver: '2 open work orders, the oldest opened 30 days ago.',
    });
  });

  it('caps the index while a critical alert is unacknowledged', () => {
    const open = healthIndex(
      facts({ alerts: { ...healthy.alerts, critical: 1 } })
    );
    // 87.5 from the contributions, held at 59.
    expect(open).toMatchObject({
      score: 59,
      band: 'poor',
      cappedBy:
        'An unacknowledged critical alert holds the index at 59 or below.',
    });
    expect(
      open.components.reduce((sum, entry) => sum + entry.contribution, 0)
    ).toBe(87.5);
    // Open work costs more points, but the alert is what holds the index down.
    const held = healthIndex(
      facts({
        alerts: { ...healthy.alerts, critical: 1 },
        backlog: { ages: [30, 30, 30, 30], breached: 0, missedWeek: 0 },
      })
    );
    expect(held.score).toBe(59);
    expect(mainDriver(held)).toEqual({
      key: 'alerts',
      driver: '1 critical alert active.',
    });
    const acknowledged = healthIndex(
      facts({
        alerts: { ...healthy.alerts, critical: 1, acknowledgedCritical: 1 },
      })
    );
    expect(acknowledged).toMatchObject({ score: 94, cappedBy: null });
    const worse = healthIndex(
      facts({
        alerts: { ...healthy.alerts, critical: 2 },
        backlog: { ages: [40, 40, 40, 40], breached: 0, missedWeek: 0 },
        failures: {
          failures: 6,
          exposureHours: 365 * 24,
          daysSinceLastFailure: 2,
        },
      })
    );
    // Below the cap already: 0 + 15 + 0.2 + 15 + 0 + 10.
    expect(worse).toMatchObject({ score: 40, cappedBy: null, band: 'poor' });
  });

  it('calls changes under five points steady', () => {
    expect(healthTrend(70, 74)).toEqual({
      previousScore: 74,
      change: -4,
      direction: 'steady',
    });
    expect(healthTrend(70, 65).direction).toBe('improving');
    expect(healthTrend(60, 65).direction).toBe('worsening');
  });
});
