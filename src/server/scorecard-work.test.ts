// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { maintenanceScorecard } from './operations';
import {
  AFTER_OCTOBER,
  facts,
  fixture,
  labor,
  metric,
  october,
  order,
  schedule,
  setupScorecardFixture,
  t,
  technician,
} from './scorecard.fixtures';

setupScorecardFixture();

describe('work management', () => {
  // October 2026 holds weeks 41 (from Monday 5 October) to 44 (to Sunday 1 November).
  it('splits labor hours by whether work was on the weekly schedule when it began', () => {
    const preventive = order({
      type: 'preventive',
      createdAt: t('10-01T00:00'),
    });
    labor(preventive, t('10-05T08:00'), 6);
    // Never scheduled: it broke into whatever week it was done in.
    const breakdown = order({
      createdAt: t('10-10T08:00'),
      startedAt: t('10-10T09:00'),
    });
    labor(breakdown, t('10-10T10:00'), 3);
    // Estimated and begun in the week it was scheduled for.
    const scheduled = order({
      createdAt: t('10-01T08:00'),
      startedAt: t('10-15T08:00'),
      estimatedHours: 2,
      scheduledWeek: '2026-W42',
    });
    labor(scheduled, t('10-15T09:00'), 2);
    // Scheduled for a later week but begun now: labor started it.
    const pulledForward = order({
      createdAt: t('10-12T08:00'),
      estimatedHours: 2,
      scheduledWeek: '2026-W44',
    });
    labor(pulledForward, t('10-20T10:00'), 2);
    // Started on the Sunday before its week, then reopened: the first start counts.
    const early = order({
      createdAt: t('10-12T08:00'),
      respondedAt: t('10-18T10:00'),
      estimatedHours: 3,
      scheduledWeek: '2026-W43',
    });
    labor(early, t('10-20T08:00'), 2);
    // On the schedule of the week it began in, but nobody estimated it.
    labor(
      order({
        type: null,
        createdAt: t('09-30T00:00'),
        scheduledWeek: '2026-W40',
      }),
      t('10-03T00:00'),
      1
    );
    labor(
      order({ createdAt: t('10-25T00:00'), scheduleId: schedule(30) }),
      t('10-25T01:00'),
      1
    );
    labor(preventive, t('09-10T08:00'), 4);
    labor(preventive, t('11-01T08:00'), 8);
    const card = october();
    expect(metric(card, 'plannedWork')).toMatchObject({
      value: 52.94,
      previous: 100,
      change: -47.06,
      trend: 'down',
      improving: false,
      status: 'off-target',
      note: null,
    });
    expect(facts(card, 'plannedWork')).toEqual({
      plannedHours: 9,
      laborHours: 17,
    });
    expect(metric(card, 'reactiveWork')).toMatchObject({
      value: 41.18,
      previous: 0,
      trend: 'up',
      improving: false,
      status: 'off-target',
    });
    expect(facts(card, 'reactiveWork')).toEqual({
      reactiveHours: 7,
      unestimatedHours: 1,
    });
  });

  it('judges PM compliance by due date, with the PM allowance', () => {
    const monthly = schedule(30);
    const done = (dueAt: string, completedAt: string, extra = {}) =>
      order({
        type: 'preventive',
        createdAt: t('09-20T00:00'),
        dueAt,
        completedAt,
        ...extra,
      });
    // Within 10% of a 30-day interval (3 days) after the due date.
    done(t('10-10T00:00'), t('10-12T00:00'), { scheduleId: monthly });
    done(t('10-20T00:00'), t('10-25T00:00'), { scheduleId: monthly });
    done(t('10-05T00:00'), t('10-05T00:00'));
    done(t('10-06T00:00'), t('10-07T00:00'), { type: 'inspection' });
    // Still open: missed without an allowance, pending while inside one.
    order({
      type: 'preventive',
      createdAt: t('09-20T00:00'),
      dueAt: t('10-15T00:00'),
    });
    order({
      type: 'preventive',
      createdAt: t('09-20T00:00'),
      dueAt: t('10-31T00:00'),
      scheduleId: monthly,
    });
    order({
      type: 'preventive',
      status: 'cancelled',
      createdAt: t('09-20T00:00'),
      dueAt: t('10-16T00:00'),
    });
    done(t('10-18T00:00'), t('10-17T00:00'), { type: 'corrective' });
    done(t('09-18T00:00'), t('09-18T00:00'));
    const card = october();
    expect(metric(card, 'pmCompliance')).toMatchObject({
      value: 40,
      previous: 100,
      status: 'off-target',
    });
    expect(facts(card, 'pmCompliance')).toEqual({
      onTime: 2,
      late: 3,
      pending: 1,
    });
    // Due dates are not a weekly schedule.
    expect(metric(card, 'scheduleCompliance').value).toBeNull();
    // Once the allowance passes, the open scheduled PM is missed too.
    const later = october(Date.parse('2026-11-03T00:00:00.001Z'));
    expect(facts(later, 'pmCompliance')).toEqual({
      onTime: 2,
      late: 4,
      pending: 0,
    });
  });

  it('judges schedule compliance by the weeks that begin in the period', () => {
    const planned = (scheduledWeek: string, extra = {}) =>
      order({ createdAt: t('09-01T00:00'), scheduledWeek, ...extra });
    planned('2026-W41', { completedAt: t('10-09T00:00') });
    // Done ahead of its week still meets it.
    planned('2026-W41', { completedAt: t('10-01T00:00') });
    planned('2026-W42', { completedAt: t('10-18T23:59') });
    planned('2026-W42', { completedAt: t('10-20T00:00') });
    planned('2026-W43');
    planned('2026-W44', { completedAt: t('10-30T00:00') });
    planned('2026-W44');
    planned('2026-W44', { status: 'cancelled' });
    // Week 40 begins on 28 September, so it is September's.
    planned('2026-W40', { completedAt: t('10-01T00:00') });
    // A due date alone puts nothing on the schedule.
    order({
      createdAt: t('10-01T00:00'),
      dueAt: t('10-02T00:00'),
      completedAt: t('10-20T00:00'),
    });
    const card = october();
    expect(metric(card, 'scheduleCompliance')).toMatchObject({
      value: 57.14,
      previous: 100,
      status: 'off-target',
    });
    expect(facts(card, 'scheduleCompliance')).toEqual({
      onTime: 4,
      late: 3,
      pending: 0,
    });
    // Week 44 runs to the end of 1 November: until then its open order is not missed.
    const sunday = october(Date.parse('2026-11-01T12:00:00.000Z'));
    expect(facts(sunday, 'scheduleCompliance')).toEqual({
      onTime: 4,
      late: 2,
      pending: 1,
    });
    expect(metric(sunday, 'scheduleCompliance').value).toBe(66.67);
  });

  it('measures the backlog open at the end of the period in crew-weeks', () => {
    order({ createdAt: t('10-01T00:00'), estimatedHours: 30 });
    order({
      status: 'in_progress',
      createdAt: t('10-25T00:00'),
      estimatedHours: 45,
    });
    // Completed or cancelled after the period: still open at its end.
    order({ createdAt: t('10-20T00:00'), completedAt: t('11-01T00:00') });
    order({
      status: 'cancelled',
      createdAt: t('10-22T00:00'),
      updatedAt: t('11-01T00:00'),
      estimatedHours: 15,
    });
    order({
      status: 'cancelled',
      createdAt: t('10-22T00:00'),
      updatedAt: t('10-23T00:00'),
    });
    order({ createdAt: t('10-02T00:00'), completedAt: t('10-15T00:00') });
    order({ createdAt: t('09-02T00:00'), completedAt: t('10-16T00:00') });
    order({ createdAt: t('11-01T00:00'), estimatedHours: 100 });
    expect(metric(october(), 'backlogWeeks')).toMatchObject({
      value: null,
      note: 'No active technician has weekly hours, so there is no crew to measure the backlog against.',
    });
    technician(40);
    technician(20);
    technician(40, false);
    const card = october();
    expect(metric(card, 'backlogWeeks')).toMatchObject({
      value: 1.5,
      status: 'watch',
    });
    expect(facts(card, 'backlogWeeks')).toEqual({
      openOrders: 4,
      estimatedHours: 90,
      unestimated: 1,
      crewHours: 60,
    });
    expect(metric(card, 'backlogAge')).toMatchObject({
      value: 15,
      status: 'on-target',
    });
    expect(facts(card, 'backlogAge')).toEqual({
      oldestDays: 31,
      olderThan30Days: 1,
    });
    // At the end of September one order was open, without an estimate.
    expect(metric(card, 'backlogWeeks')).toMatchObject({
      previous: null,
      trend: null,
    });
    expect(metric(card, 'backlogAge').previous).toBe(29);
    const september = maintenanceScorecard(
      fixture.db,
      fixture.alice.id,
      fixture.alice.id,
      { period: 'month', at: '2026-09-15T00:00:00.000Z' },
      AFTER_OCTOBER
    );
    expect(metric(september, 'backlogWeeks')).toMatchObject({
      value: null,
      note: 'None of the work orders open at the end of this period has an estimate.',
    });
  });

  it('times responses by the first start and judges them by their targets', () => {
    // Responded in 2 hours against a 4-hour target.
    order({
      createdAt: t('10-03T00:00'),
      startedAt: t('10-03T02:00'),
      responseDueAt: t('10-03T04:00'),
    });
    // Responded in 10 hours against the same target: a breach.
    order({
      createdAt: t('10-10T00:00'),
      startedAt: t('10-10T10:00'),
      responseDueAt: t('10-10T04:00'),
    });
    // Unclassified work runs the clock too; this priority had no target.
    order({
      type: null,
      createdAt: t('10-20T00:00'),
      startedAt: t('10-20T06:00'),
    });
    // Breached in September, first started in October, then reopened.
    order({
      createdAt: t('09-28T00:00'),
      respondedAt: t('10-01T00:00'),
      responseDueAt: t('09-28T04:00'),
      responseBreachedAt: t('09-28T04:00'),
    });
    // Planned work runs no clock; work started after the period counts in its own.
    order({
      type: 'preventive',
      createdAt: t('10-01T00:00'),
      startedAt: t('10-05T00:00'),
    });
    order({ createdAt: t('10-30T00:00'), startedAt: t('11-01T00:00') });
    order({
      createdAt: t('09-01T00:00'),
      startedAt: t('09-01T01:00'),
      responseDueAt: t('09-01T02:00'),
    });
    const card = october();
    expect(metric(card, 'responseTime')).toMatchObject({
      value: 22.5,
      previous: 1,
      trend: 'up',
      improving: false,
      status: 'off-target',
      note: null,
    });
    expect(facts(card, 'responseTime')).toEqual({
      started: 4,
      medianHours: 8,
      measured: 3,
      withinTargetPercent: 33.33,
    });
    expect(metric(card, 'responseTime').facts[3].previous).toBe(100);
  });

  it('cannot judge response time without service-level targets', () => {
    order({ createdAt: t('10-03T00:00'), startedAt: t('10-03T05:00') });
    expect(metric(october(), 'responseTime')).toMatchObject({
      value: 5,
      status: 'no-data',
      note: 'None of this work had a service-level target for its priority to judge it by.',
    });
  });
});
