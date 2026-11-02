// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  maintenanceScorecard,
  reliabilityReport,
  SCORECARD_COST_ASSETS,
  SCORECARD_RATE,
  type MaintenanceScorecard,
} from './operations';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
});
afterEach(() => fixture.db.close());

/** October 2026 is complete, so it is compared with all of September. */
const AFTER_OCTOBER = Date.parse('2026-11-02T00:00:00.000Z');
const october = (now = AFTER_OCTOBER) =>
  maintenanceScorecard(
    fixture.db,
    fixture.alice.id,
    fixture.alice.id,
    { period: 'month', at: '2026-10-15T00:00:00.000Z' },
    now
  );
const metric = (card: MaintenanceScorecard, key: string) =>
  card.metrics.find((item) => item.key === key)!;
const facts = (card: MaintenanceScorecard, key: string) =>
  Object.fromEntries(
    metric(card, key).facts.map((fact) => [fact.key, fact.current])
  );
const t = (value: string) => `2026-${value}:00.000Z`;

function asset(name: string, createdAt = '2026-01-01T00:00:00.000Z') {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, 'Pump', '', 'active', 1, ?, ?)"
    )
    .run(id, fixture.alice.id, name, createdAt, createdAt);
  return id;
}
function order(input: {
  type?: 'corrective' | 'preventive' | 'inspection' | null;
  status?: 'open' | 'in_progress' | 'completed' | 'cancelled';
  createdAt: string;
  startedAt?: string;
  /** The first start, kept by the response clock; defaults to startedAt. */
  respondedAt?: string;
  responseDueAt?: string;
  responseBreachedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  dueAt?: string;
  assetId?: string;
  scheduleId?: string;
  estimatedHours?: number;
  scheduledWeek?: string;
}) {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, started_at, completed_at, schedule_id, estimated_hours, scheduled_week, sla_responded_at, sla_response_due_at, sla_response_breached_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Work', '', 'medium', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      id,
      fixture.alice.id,
      input.assetId ?? null,
      input.status ?? (input.completedAt ? 'completed' : 'open'),
      input.dueAt ?? null,
      input.type === undefined ? 'corrective' : input.type,
      input.startedAt ?? null,
      input.completedAt ?? null,
      input.scheduleId ?? null,
      input.estimatedHours ?? null,
      input.scheduledWeek ?? null,
      input.respondedAt ?? input.startedAt ?? null,
      input.responseDueAt ?? null,
      input.responseBreachedAt ?? null,
      input.createdAt,
      input.updatedAt ?? input.completedAt ?? input.createdAt
    );
  return id;
}
function technician(weeklyHours: number, active = true) {
  const stamp = t('01-01T00:00');
  fixture.db
    .prepare(
      'INSERT INTO technicians (id, user_id, member_id, name, weekly_hours, active, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)'
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      `Fitter ${randomUUID()}`,
      weeklyHours,
      active ? 1 : 0,
      stamp,
      stamp
    );
}
function labor(orderId: string, performedAt: string, hours: number, rate = 50) {
  fixture.db
    .prepare(
      "INSERT INTO labor_entries (id, user_id, work_order_id, technician, performed_at, hours, hourly_rate, note, created_at) VALUES (?, ?, ?, 'Tech', ?, ?, ?, '', ?)"
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      orderId,
      performedAt,
      hours,
      rate,
      performedAt
    );
}
function schedule(intervalDays: number) {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO maintenance_schedules (id, user_id, asset_id, title, description, priority, maintenance_type, interval_days, lead_days, next_due_at, active, version, created_at, updated_at) VALUES (?, ?, NULL, 'Lubricate', '', 'medium', 'preventive', ?, 0, '2027-01-01T00:00:00.000Z', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
    )
    .run(id, fixture.alice.id, intervalDays);
  return id;
}

describe('the scorecard of an empty workspace', () => {
  it('lists every metric with its definition and nothing to report', () => {
    const card = october();
    expect(card.period).toBe('month');
    expect(card.current).toMatchObject({
      label: 'October 2026',
      since: '2026-10-01T00:00:00.000Z',
      until: '2026-10-31T23:59:59.999Z',
      partial: false,
    });
    expect(card.previous.label).toBe('September 2026');
    expect(card.metrics.map((item) => item.key)).toEqual([
      'plannedWork',
      'reactiveWork',
      'pmCompliance',
      'scheduleCompliance',
      'backlogWeeks',
      'backlogAge',
      'responseTime',
      'mttr',
      'mtbf',
      'oee',
      'maintenanceCost',
      'inventoryValue',
      'inventoryTurns',
      'stockOuts',
    ]);
    expect(card.summary).toEqual({
      onTarget: 0,
      watch: 0,
      offTarget: 0,
      noData: 14,
    });
    expect(metric(card, 'plannedWork')).toMatchObject({
      value: null,
      previous: null,
      trend: null,
      improving: null,
      status: 'no-data',
      note: 'No labor was booked in this period.',
      reference: 'SMRP planned work',
      target: { better: 'higher', good: { min: 85, max: null } },
    });
    // Zero cost is a value, but there is nothing to compare its change with.
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 0,
      previous: 0,
      trend: 'flat',
      status: 'no-data',
      note: 'The target is a change from the previous period, which had nothing to compare with.',
    });
    expect(card.costs).toEqual({ byType: [], byAsset: [], assets: 0 });
    expect(card.generatedAt).toBe('2026-11-02T00:00:00.000Z');
  });

  it('refuses a period that has not started', () => {
    expect(() =>
      maintenanceScorecard(
        fixture.db,
        fixture.alice.id,
        fixture.alice.id,
        { period: 'quarter', at: '2027-01-01T00:00:00.000Z' },
        AFTER_OCTOBER
      )
    ).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_PERIOD' }));
  });

  it('reports a period that began this very millisecond', () => {
    const start = Date.parse('2026-11-01T00:00:00.000Z');
    const card = maintenanceScorecard(
      fixture.db,
      fixture.alice.id,
      fixture.alice.id,
      { period: 'month' },
      start
    );
    expect(card.current).toMatchObject({
      since: '2026-11-01T00:00:00.000Z',
      until: '2026-11-01T00:00:00.000Z',
      partial: true,
    });
    expect(metric(card, 'mttr').facts[0]).toMatchObject({
      key: 'repairs',
      current: 0,
    });
  });
});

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

describe('equipment reliability', () => {
  it('matches the reliability report for repair time and failure interval', () => {
    const pump = asset('Pump');
    order({
      assetId: pump,
      createdAt: t('10-03T00:00'),
      startedAt: t('10-03T02:00'),
      completedAt: t('10-03T06:00'),
    });
    order({ assetId: pump, createdAt: t('10-20T00:00') });
    order({
      assetId: pump,
      createdAt: t('09-10T00:00'),
      startedAt: t('09-10T01:00'),
      completedAt: t('09-10T03:00'),
    });
    const card = october();
    const report = reliabilityReport(
      fixture.db,
      fixture.alice.id,
      { since: card.current.since, until: card.current.until },
      AFTER_OCTOBER
    );
    expect(metric(card, 'mttr')).toMatchObject({
      value: report.corrective.mttrHours,
      previous: 2,
      trend: 'up',
      improving: false,
      status: 'off-target',
    });
    expect(metric(card, 'mttr').value).toBe(4);
    expect(metric(card, 'mtbf')).toMatchObject({
      value: report.corrective.mtbfHours,
      previous: 720,
      status: 'off-target',
    });
    expect(facts(card, 'mtbf')).toEqual({
      failures: 2,
      availabilityPercent: report.corrective.availabilityPercent,
    });
  });

  it('measures OEE from production runs started in the period', () => {
    const line = asset('Line');
    fixture.db
      .prepare(
        "INSERT INTO production_runs (id, user_id, asset_id, started_at, ended_at, planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count, downtime_json, notes, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 480, 60, 30, 700, 665, '[]', '', 1, ?, ?)"
      )
      .run(
        randomUUID(),
        fixture.alice.id,
        line,
        t('10-08T06:00'),
        t('10-08T14:00'),
        t('10-08T14:00'),
        t('10-08T14:00')
      );
    const card = october();
    expect(metric(card, 'oee')).toMatchObject({
      value: 69.27,
      previous: null,
      status: 'watch',
      note: null,
    });
    expect(facts(card, 'oee')).toEqual({
      runs: 1,
      availabilityPercent: 87.5,
      performancePercent: 83.33,
      qualityPercent: 95,
    });
    expect(metric(card, 'oee').facts[0].previous).toBe(0);
  });
});

describe('cost and stores', () => {
  function part(input: {
    sku: string;
    unitCost: number;
    reorderPoint: number;
    onHand: number;
    createdAt?: string;
  }) {
    const id = randomUUID();
    const createdAt = input.createdAt ?? t('08-01T00:00');
    fixture.db
      .prepare(
        "INSERT INTO parts (id, user_id, sku, name, unit, unit_cost, on_hand, reorder_point, reorder_quantity, location, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'pcs', ?, ?, ?, 0, '', 1, 1, ?, ?)"
      )
      .run(
        id,
        fixture.alice.id,
        input.sku,
        input.sku,
        input.unitCost,
        input.onHand,
        input.reorderPoint,
        createdAt,
        createdAt
      );
    return id;
  }
  function move(
    partId: string,
    kind: 'receive' | 'issue',
    quantity: number,
    unitCost: number,
    balanceAfter: number,
    createdAt: string,
    workOrderId: string | null = null
  ) {
    fixture.db
      .prepare(
        "INSERT INTO part_transactions (id, user_id, part_id, work_order_id, kind, quantity, unit_cost, balance_after, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)"
      )
      .run(
        randomUUID(),
        fixture.alice.id,
        partId,
        workOrderId,
        kind,
        quantity,
        unitCost,
        balanceAfter,
        createdAt
      );
  }

  it('totals cost by maintenance type and asset for both periods', () => {
    const pump = asset('Pump');
    const repair = order({ assetId: pump, createdAt: t('10-01T00:00') });
    const bearing = part({
      sku: 'B-1',
      unitCost: 10,
      reorderPoint: 0,
      onHand: 8,
    });
    move(bearing, 'receive', 10, 10, 10, t('08-01T00:00'));
    move(bearing, 'issue', -2, 10, 8, t('10-02T00:00'), repair);
    labor(repair, t('10-02T00:00'), 1.5, 40);
    labor(
      order({ type: 'preventive', createdAt: t('09-01T00:00') }),
      t('09-05T00:00'),
      2
    );
    labor(
      order({ type: null, createdAt: t('09-01T00:00') }),
      t('09-06T00:00'),
      2
    );
    const card = october();
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 80,
      previous: 200,
      change: -120,
      trend: 'down',
      improving: null,
      status: 'off-target',
    });
    expect(facts(card, 'maintenanceCost')).toEqual({
      partsCost: 20,
      laborCost: 60,
      laborHours: 1.5,
    });
    expect(card.costs).toEqual({
      byType: [
        { maintenanceType: 'corrective', current: 80, previous: 0 },
        // Equal costs are listed by name.
        { maintenanceType: 'preventive', current: 0, previous: 100 },
        { maintenanceType: 'unclassified', current: 0, previous: 100 },
      ],
      byAsset: [
        { assetId: pump, name: 'Pump', current: 80, previous: 0 },
        { assetId: null, name: 'No specific asset', current: 0, previous: 200 },
      ],
      assets: 2,
    });
  });

  it(`lists the ${SCORECARD_COST_ASSETS} costliest assets and counts the rest`, () => {
    for (let index = 0; index < SCORECARD_COST_ASSETS + 2; index++)
      labor(
        order({
          assetId: asset(`Asset ${index}`),
          createdAt: t('10-01T00:00'),
        }),
        t('10-02T00:00'),
        index + 1
      );
    const card = october();
    expect(card.costs.assets).toBe(SCORECARD_COST_ASSETS + 2);
    expect(card.costs.byAsset).toHaveLength(SCORECARD_COST_ASSETS);
    expect(card.costs.byAsset[0]).toMatchObject({
      name: 'Asset 11',
      current: 600,
    });
  });

  it('values stock, turns and stock-outs from the stock ledger', () => {
    const job = order({ createdAt: t('10-01T00:00') });
    // Emptied by an issue in October, then restocked.
    const bearing = part({ sku: 'A', unitCost: 5, reorderPoint: 2, onHand: 8 });
    move(bearing, 'receive', 10, 5, 10, t('08-01T00:00'));
    move(bearing, 'issue', -4, 5, 6, t('10-05T00:00'), job);
    move(bearing, 'issue', -6, 5, 0, t('10-20T00:00'), job);
    move(bearing, 'receive', 8, 5, 8, t('10-25T00:00'));
    // Stocked but never received: out all along.
    part({ sku: 'B', unitCost: 3, reorderPoint: 1, onHand: 0 });
    // Not stocked (no reorder point), but its value counts.
    const grease = part({
      sku: 'C',
      unitCost: 1,
      reorderPoint: 0,
      onHand: 100,
    });
    move(grease, 'receive', 100, 1, 100, t('08-01T00:00'));
    const filter = part({ sku: 'E', unitCost: 2, reorderPoint: 1, onHand: 5 });
    move(filter, 'receive', 5, 2, 5, t('08-01T00:00'));
    // Added after October.
    part({
      sku: 'D',
      unitCost: 1,
      reorderPoint: 1,
      onHand: 0,
      createdAt: t('11-01T00:00'),
    });
    const card = october();
    expect(metric(card, 'inventoryValue')).toMatchObject({
      value: 150,
      previous: 160,
      status: 'on-target',
    });
    expect(facts(card, 'inventoryValue')).toEqual({ partsInStock: 3 });
    // 50 issued in 31 days is 589.11 a year, over an average stock of 155.
    expect(metric(card, 'inventoryTurns')).toMatchObject({
      value: 3.8,
      previous: 0,
      status: 'on-target',
    });
    expect(facts(card, 'inventoryTurns')).toEqual({
      issuedValue: 50,
      averageValue: 155,
    });
    expect(metric(card, 'stockOuts')).toMatchObject({
      value: 66.67,
      previous: 33.33,
      status: 'off-target',
    });
    expect(facts(card, 'stockOuts')).toEqual({ partsOut: 2, stockedParts: 3 });
  });

  it('takes the later of two movements made in the same millisecond', () => {
    const seal = part({ sku: 'S', unitCost: 4, reorderPoint: 0, onHand: 2 });
    move(seal, 'receive', 5, 4, 5, t('10-10T12:00'));
    move(seal, 'issue', -3, 4, 2, t('10-10T12:00'));
    expect(metric(october(), 'inventoryValue').value).toBe(8);
  });
});

describe('a period still running', () => {
  it('compares it with the same span of the period before', () => {
    const preventive = order({
      type: 'preventive',
      createdAt: t('10-01T00:00'),
    });
    labor(preventive, t('11-03T00:00'), 2, 50);
    labor(preventive, t('10-05T00:00'), 1, 50);
    labor(preventive, t('10-20T00:00'), 9, 50);
    const card = maintenanceScorecard(
      fixture.db,
      fixture.alice.id,
      fixture.alice.id,
      { period: 'month' },
      Date.parse('2026-11-10T12:00:00.000Z')
    );
    expect(card.current).toMatchObject({
      label: 'November 2026',
      until: '2026-11-10T12:00:00.000Z',
      partial: true,
    });
    expect(card.previous).toMatchObject({
      label: 'October 2026',
      until: '2026-10-10T12:00:00.000Z',
      partial: true,
    });
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 100,
      previous: 50,
      status: 'off-target',
    });
  });
});

describe('GET /reports/scorecard', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function body<T = MaintenanceScorecard>(
    response: Promise<Response>,
    status = 200
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    return (await value.json()) as {
      data: T;
      error: { code: string; message: string };
    };
  }
  async function token(scopes: string[]) {
    const minted = await fixture.request('/auth/tokens', {
      method: 'POST',
      body: { name: 'Scorecard', password: PASSWORD, scopes, expiresInDays: 1 },
    });
    return ((await minted.json()) as { data: { secret: string } }).data.secret;
  }
  const withToken = (secret: string, query = '') =>
    fixture.request('/reports/scorecard' + query, {
      cookie: '',
      origin: '',
      headers: { Authorization: 'Bearer ' + secret },
    });

  it('reports the running month for the workspace and nobody else', async () => {
    labor(
      order({ type: 'preventive', createdAt: t('10-01T00:00') }),
      t('10-02T00:00'),
      3
    );
    const own = await body(fixture.request('/reports/scorecard'));
    expect(own.data.current).toMatchObject({
      label: 'October 2026',
      until: '2026-10-28T00:00:00.000Z',
      partial: true,
    });
    expect(own.data.previous).toMatchObject({
      label: 'September 2026',
      until: '2026-09-28T00:00:00.000Z',
    });
    expect(metric(own.data, 'plannedWork').value).toBe(100);
    const other = await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    expect(metric(other.data, 'plannedWork').value).toBeNull();
    expect(other.data.summary.noData).toBe(14);
  });

  it('reports a chosen quarter', async () => {
    const quarter = await body(
      fixture.request(
        '/reports/scorecard?period=quarter&at=2026-08-15T10:00:00%2B02:00'
      )
    );
    expect(quarter.data).toMatchObject({
      period: 'quarter',
      current: { label: 'Q3 2026', partial: false },
      previous: { label: 'Q2 2026' },
    });
  });

  it('validates the period and the date', async () => {
    for (const query of [
      '?period=year',
      '?at=yesterday',
      '?at=2026-10-01',
      '?assetId=00000000-0000-4000-8000-000000000000',
    ])
      expect(
        (await body(fixture.request('/reports/scorecard' + query), 400)).error
          .code,
        query
      ).toBe('VALIDATION_ERROR');
    expect(
      (
        await body(
          fixture.request('/reports/scorecard?at=2026-11-01T00:00:00Z'),
          400
        )
      ).error.code
    ).toBe('INVALID_PERIOD');
  });

  it('needs the inventory and production read scopes on a token', async () => {
    const narrow = await token(['work-orders:read']);
    const refused = await body(withToken(narrow), 403);
    expect(refused.error).toEqual({
      code: 'INSUFFICIENT_SCOPE',
      message:
        'The scorecard also needs the inventory:read and production:read scopes.',
    });
    const partial = await token(['work-orders:read', 'inventory:read']);
    expect((await body(withToken(partial), 403)).error.message).toBe(
      'The scorecard also needs the production:read scope.'
    );
    const response = await withToken(await token(['inventory:read']));
    expect(response.status).toBe(403);
    expect(response.headers.get('WWW-Authenticate')).toContain(
      'insufficient_scope'
    );
    const full = await token([
      'work-orders:read',
      'inventory:read',
      'production:read',
    ]);
    expect((await body(withToken(full, '?period=quarter'))).data.period).toBe(
      'quarter'
    );
  });

  it(`opens ${SCORECARD_RATE.maximum} scorecards a minute per caller`, async () => {
    for (let index = 0; index < SCORECARD_RATE.maximum; index++)
      await body(fixture.request('/reports/scorecard'));
    const refused = await fixture.request('/reports/scorecard');
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe('RATE_LIMITED');
    expect(refused.headers.get('Retry-After')).toBe('60');
    // A period that has not started is refused before it is counted.
    expect(
      (
        await body(
          fixture.request('/reports/scorecard?at=2027-01-01T00:00:00Z'),
          400
        )
      ).error.code
    ).toBe('INVALID_PERIOD');
    await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    fixture.advance(SCORECARD_RATE.windowMs);
    await body(fixture.request('/reports/scorecard'));
  });

  it('is open to every workspace role, viewers included', async () => {
    labor(order({ createdAt: t('10-01T00:00') }), t('10-01T02:00'), 2);
    const invite = await body<{ code: string }>(
      fixture.request('/account/team/invitations', {
        method: 'POST',
        body: { role: 'viewer', expiresInDays: 3 },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/accept', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { code: invite.data.code },
      }),
      201
    );
    await body(
      fixture.request('/account/memberships/active', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: { workspaceId: fixture.alice.id },
      })
    );
    const shared = await body(
      fixture.request('/reports/scorecard', { cookie: fixture.bob.cookie })
    );
    expect(metric(shared.data, 'reactiveWork').value).toBe(100);
  });
});
