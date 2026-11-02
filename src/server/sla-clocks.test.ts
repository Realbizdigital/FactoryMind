// @vitest-environment node
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase, migrations } from './database';
import { createSchedule, getOrder, runSchedules } from './operations';
import { scheduleSchema } from './contracts';
import {
  alice,
  code,
  events,
  fixture,
  HOUR,
  iso,
  open,
  patch,
  read,
  setTargets,
  setupSlaFixture,
} from './sla.fixtures';

setupSlaFixture();

describe('clocks on work orders', () => {
  it("starts response and resolution clocks on reactive work from its priority's targets", () => {
    setTargets('high', 2, 24);
    setTargets('low', null, 72);
    const opened = fixture.now();
    const corrective = open({
      priority: 'high',
      maintenanceType: 'corrective',
    });
    expect(corrective.sla).toEqual({
      response: {
        targetHours: 2,
        dueAt: iso(opened + 2 * HOUR),
        stoppedAt: null,
        state: 'on_track',
        breachedAt: null,
      },
      resolution: {
        targetHours: 24,
        dueAt: iso(opened + 24 * HOUR),
        stoppedAt: null,
        state: 'on_track',
        breachedAt: null,
      },
    });
    expect(open({ priority: 'low' }).sla).toMatchObject({
      response: null,
      resolution: { targetHours: 72, dueAt: iso(opened + 72 * HOUR) },
    });
    // No targets for the priority, or planned work: no clocks.
    expect(open({ priority: 'medium' }).sla).toEqual({
      response: null,
      resolution: null,
    });
    for (const maintenanceType of ['preventive', 'inspection'])
      expect(open({ priority: 'high', maintenanceType }).sla).toEqual({
        response: null,
        resolution: null,
      });
  });

  it('turns at risk in the last quarter of a target and breaches once the due time passes', () => {
    setTargets('critical', 1, 4);
    const order = open({ priority: 'critical' });
    fixture.advance(0.75 * HOUR - 1);
    expect(read(order).sla.response!.state).toBe('on_track');
    fixture.advance(1);
    expect(read(order).sla.response!.state).toBe('at_risk');
    fixture.advance(0.25 * HOUR);
    // Exactly at the due time the target can still be met.
    expect(read(order).sla.response).toMatchObject({
      state: 'at_risk',
      breachedAt: null,
    });
    fixture.advance(1);
    expect(read(order).sla).toMatchObject({
      response: { state: 'breached', breachedAt: order.sla.response!.dueAt },
      resolution: { state: 'on_track', breachedAt: null },
    });
  });

  it('stops each clock the first time work starts or completes, and keeps it through reopening', () => {
    setTargets('high', 2, 24);
    const order = open({ priority: 'high' });
    fixture.advance(HOUR);
    const startedAt = iso(fixture.now());
    let current = patch(order, { status: 'in_progress' });
    expect(current.sla.response).toMatchObject({
      state: 'met',
      stoppedAt: startedAt,
      breachedAt: null,
    });
    expect(current.sla.resolution!.state).toBe('on_track');
    fixture.advance(3 * HOUR);
    const completedAt = iso(fixture.now());
    current = patch(order, { status: 'completed' });
    expect(current.sla.resolution).toMatchObject({
      state: 'met',
      stoppedAt: completedAt,
    });
    // Reopening and finishing again later does not move either clock.
    fixture.advance(48 * HOUR);
    patch(order, { status: 'open' });
    patch(order, { status: 'in_progress' });
    current = patch(order, { status: 'completed' });
    expect(current.startedAt).not.toBe(startedAt);
    expect(current.sla).toMatchObject({
      response: { state: 'met', stoppedAt: startedAt },
      resolution: { state: 'met', stoppedAt: completedAt },
    });
  });

  it('counts work started or finished after its due time as breached', () => {
    setTargets('high', 2, 24);
    const order = open({ priority: 'high' });
    fixture.advance(3 * HOUR);
    const late = patch(order, { status: 'in_progress' });
    expect(late.sla.response).toMatchObject({
      state: 'breached',
      stoppedAt: iso(fixture.now()),
      breachedAt: order.sla.response!.dueAt,
    });
    fixture.advance(30 * HOUR);
    expect(patch(order, { status: 'completed' }).sla.resolution).toMatchObject({
      state: 'breached',
      breachedAt: order.sla.resolution!.dueAt,
    });
  });

  it('does not measure cancelled work, and resumes the clocks when it is reopened', () => {
    setTargets('high', 2, 24);
    const order = open({ priority: 'high' });
    expect(patch(order, { status: 'cancelled' }).sla).toMatchObject({
      response: { state: 'cancelled', breachedAt: null },
      resolution: { state: 'cancelled', breachedAt: null },
    });
    fixture.advance(3 * HOUR);
    expect(read(order).sla.response!.state).toBe('cancelled');
    // Reopened, the work is measured from when it was first opened.
    expect(patch(order, { status: 'open' }).sla).toMatchObject({
      response: { state: 'breached', dueAt: order.sla.response!.dueAt },
      resolution: { state: 'on_track' },
    });
  });

  it('retimes running clocks from the opening time when the priority changes', () => {
    setTargets('critical', 1, 4);
    setTargets('medium', 8, 48);
    const order = open({ priority: 'medium' });
    fixture.advance(0.5 * HOUR);
    expect(patch(order, { priority: 'critical' }).sla).toMatchObject({
      response: {
        targetHours: 1,
        dueAt: iso(Date.parse(order.createdAt) + HOUR),
        state: 'on_track',
      },
      resolution: { targetHours: 4, state: 'on_track' },
    });
    // A priority without targets stops measuring work that had not reached a milestone.
    expect(patch(order, { priority: 'low' }).sla).toEqual({
      response: null,
      resolution: null,
    });
    expect(patch(order, { priority: 'medium' }).sla.response).toMatchObject({
      targetHours: 8,
      dueAt: order.sla.response!.dueAt,
    });
  });

  it('keeps clocks that stopped, breached or fell due when the priority changes', () => {
    setTargets('critical', 1, 4);
    setTargets('low', 24, 72);
    const breached = open({ priority: 'critical', title: 'Breached' });
    const started = open({ priority: 'critical', title: 'Started' });
    fixture.advance(0.5 * HOUR);
    patch(started, { status: 'in_progress' });
    fixture.advance(HOUR);
    // Lowering the priority does not hide a breach or a met target...
    expect(patch(breached, { priority: 'low' }).sla).toMatchObject({
      response: {
        targetHours: 1,
        state: 'breached',
        breachedAt: breached.sla.response!.dueAt,
      },
      resolution: { targetHours: 72, state: 'on_track' },
    });
    expect(patch(started, { priority: 'low' }).sla).toMatchObject({
      response: { targetHours: 1, state: 'met' },
      resolution: { targetHours: 72, state: 'on_track' },
    });
    // ...and raising it never starts a clock on a milestone already reached.
    setTargets('medium', 2, 8);
    const quiet = open({ priority: 'high', title: 'No targets yet' });
    patch(quiet, { status: 'in_progress' });
    expect(patch(quiet, { priority: 'medium' }).sla).toMatchObject({
      response: null,
      resolution: { targetHours: 8, state: 'on_track' },
    });
  });

  it('audits each priority change with the due times it left on both clocks', () => {
    setTargets('critical', 1, 4);
    setTargets('medium', 8, 48);
    const order = open({ priority: 'medium' });
    const opened = Date.parse(order.createdAt);
    const due = (hours: number) => iso(opened + hours * HOUR);
    fixture.advance(0.5 * HOUR);
    patch(order, { priority: 'critical' });
    patch(order, { priority: 'low' });
    patch(order, { priority: 'medium' });
    expect(events('work_order.reprioritized')).toEqual([
      {
        priority: 'critical',
        previousPriority: 'medium',
        responseDueAt: due(1),
        previousResponseDueAt: due(8),
        resolutionDueAt: due(4),
        previousResolutionDueAt: due(48),
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
      // A priority without targets stops both clocks, and the log says so.
      {
        priority: 'low',
        previousPriority: 'critical',
        responseDueAt: null,
        previousResponseDueAt: due(1),
        resolutionDueAt: null,
        previousResolutionDueAt: due(4),
        responseClockStopped: true,
        resolutionClockStopped: true,
      },
      {
        priority: 'medium',
        previousPriority: 'low',
        responseDueAt: due(8),
        previousResponseDueAt: null,
        resolutionDueAt: due(48),
        previousResolutionDueAt: null,
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
    ]);
    // An edit that keeps the priority records no change of it.
    patch(order, { title: 'Pump leaking badly', priority: 'medium' });
    expect(events('work_order.reprioritized')).toHaveLength(3);
  });

  it('refuses to stop the clocks of late work by changing its priority, cancelled or not', () => {
    setTargets('high', 2, 24);
    setTargets('medium', 8, null);
    setTargets('critical', 1, 4);
    const late = open({ priority: 'high', title: 'Late' });
    const met = open({ priority: 'high', title: 'Started in time' });
    fixture.advance(HOUR);
    patch(met, { status: 'in_progress' });
    fixture.advance(2 * HOUR);
    // No targets at all, or none for the clock still running: both would hide it.
    for (const priority of ['low', 'medium'])
      expect(code(() => patch(late, { priority }))).toBe('SLA_BREACHED');
    patch(late, { status: 'cancelled' });
    expect(code(() => patch(late, { priority: 'low' }))).toBe('SLA_BREACHED');
    // A priority that keeps measuring the running clock is still allowed, and re-times it.
    expect(patch(late, { priority: 'critical' }).sla).toMatchObject({
      response: { targetHours: 2, state: 'breached' },
      resolution: { targetHours: 4 },
    });
    // Work that has missed nothing may still move to a priority without targets.
    expect(patch(met, { priority: 'low' }).sla).toMatchObject({
      response: { state: 'met' },
      resolution: null,
    });
    expect(
      events('work_order.reprioritized').map((event) => [
        event.priority,
        event.responseClockStopped,
        event.resolutionClockStopped,
      ])
    ).toEqual([
      ['critical', false, false],
      ['low', false, true],
    ]);
  });

  it('stops measuring work that becomes planned and starts when it becomes corrective', () => {
    setTargets('high', 2, 24);
    const order = open({ priority: 'high' });
    expect(patch(order, { maintenanceType: 'preventive' }).sla).toEqual({
      response: null,
      resolution: null,
    });
    fixture.advance(HOUR);
    expect(patch(order, { maintenanceType: 'corrective' }).sla).toMatchObject({
      response: { dueAt: order.sla.response!.dueAt, state: 'on_track' },
      resolution: { dueAt: order.sla.resolution!.dueAt },
    });
    // Each change of type names both types and the clocks it stopped.
    expect(events('work_order.reclassified')).toEqual([
      {
        maintenanceType: 'preventive',
        previousMaintenanceType: null,
        responseClockStopped: true,
        resolutionClockStopped: true,
      },
      {
        maintenanceType: 'corrective',
        previousMaintenanceType: 'preventive',
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
    ]);
  });

  it('records which clocks reclassifying stopped, keeping those already met', () => {
    setTargets('high', 2, 24);
    const order = open({ priority: 'high', maintenanceType: 'corrective' });
    fixture.advance(HOUR);
    patch(order, { status: 'in_progress' });
    const planned = patch(order, { maintenanceType: 'inspection' });
    expect(planned.sla).toMatchObject({
      response: { state: 'met' },
      resolution: null,
    });
    // Between reactive types, and between planned ones, no clock stops.
    patch(order, { maintenanceType: 'preventive' });
    const plain = open({ priority: 'high', title: 'Unclassified' });
    patch(plain, { maintenanceType: 'corrective' });
    expect(read(plain).sla.response!.dueAt).toBe(plain.sla.response!.dueAt);
    expect(events('work_order.reclassified')).toEqual([
      {
        maintenanceType: 'inspection',
        previousMaintenanceType: 'corrective',
        responseClockStopped: false,
        resolutionClockStopped: true,
      },
      {
        maintenanceType: 'preventive',
        previousMaintenanceType: 'inspection',
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
      {
        maintenanceType: 'corrective',
        previousMaintenanceType: null,
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
    ]);
    // An edit that keeps the type records no reclassification.
    patch(plain, { title: 'Renamed', maintenanceType: 'corrective' });
    expect(events('work_order.reclassified')).toHaveLength(3);
  });

  it('refuses to make work planned once it has missed a target, cancelled or not', () => {
    setTargets('high', 2, 24);
    const late = open({ priority: 'high', title: 'Late' });
    fixture.advance(3 * HOUR);
    for (const maintenanceType of ['preventive', 'inspection'])
      expect(code(() => patch(late, { maintenanceType }))).toBe('SLA_BREACHED');
    // Started late: the response clock stopped, but as a breach.
    const started = open({ priority: 'high', title: 'Started late' });
    fixture.advance(3 * HOUR);
    patch(started, { status: 'in_progress' });
    expect(code(() => patch(started, { maintenanceType: 'preventive' }))).toBe(
      'SLA_BREACHED'
    );
    // Cancelling after the breach does not open a way round it.
    patch(late, { status: 'cancelled' });
    expect(code(() => patch(late, { maintenanceType: 'preventive' }))).toBe(
      'SLA_BREACHED'
    );
    expect(read(late)).toMatchObject({
      maintenanceType: null,
      sla: {
        response: { state: 'breached' },
        resolution: { dueAt: late.sla.resolution!.dueAt },
      },
    });
    // It stays reactive work and can still be classified as such.
    expect(
      patch(late, { maintenanceType: 'corrective' }).sla.response
    ).toMatchObject({
      state: 'breached',
    });
    expect(events('work_order.reclassified')).toEqual([
      {
        maintenanceType: 'corrective',
        previousMaintenanceType: null,
        responseClockStopped: false,
        resolutionClockStopped: false,
      },
    ]);
  });

  it('applies changed targets to work opened afterwards', () => {
    setTargets('high', 2, 24);
    const before = open({ priority: 'high', title: 'Before' });
    setTargets('high', 1, 12);
    const after = open({ priority: 'high', title: 'After' });
    expect(read(before).sla.response!.targetHours).toBe(2);
    expect(after.sla.response!.targetHours).toBe(1);
    // An edit that leaves priority and type alone keeps the clocks too.
    expect(
      patch(before, { title: 'Before, renamed', priority: 'high' }).sla.response
    ).toMatchObject({ targetHours: 2 });
  });

  it('runs no clocks on preventive work opened by schedules', () => {
    setTargets('medium', 2, 24);
    createSchedule(
      fixture.db,
      alice(),
      scheduleSchema.parse({
        title: 'Lubricate conveyor',
        intervalDays: 7,
        firstDueAt: iso(fixture.now()),
      }),
      fixture.now()
    );
    const run = runSchedules(fixture.db, alice(), fixture.now());
    expect(run.generated).toHaveLength(1);
    const order = getOrder(
      fixture.db,
      alice(),
      run.generated[0].workOrderId,
      fixture.now()
    );
    expect(order.priority).toBe('medium');
    expect(order.sla).toEqual({ response: null, resolution: null });
  });
});

it('keeps the first start and completion of work recorded before migration 22', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT'
  );
  for (const migration of migrations.filter((item) => item.version < 22)) {
    db.exec(migration.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(
      migration.version,
      createHash('sha256').update(migration.sql).digest('hex'),
      '2026-01-01T00:00:00.000Z'
    );
  }
  db.exec(
    `INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'legacy@example.test', 'Legacy', 'hash', '2026-01-01T00:00:00.000Z');
     INSERT INTO work_orders (id, user_id, title, description, priority, status, started_at, completed_at, version, created_at, updated_at) VALUES
       ('done', 'u1', 'Done', '', 'high', 'completed', '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', 3, '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z'),
       ('new', 'u1', 'New', '', 'high', 'open', NULL, NULL, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');`
  );
  migrateDatabase(db);
  expect(
    db
      .prepare(
        'SELECT id, sla_responded_at, sla_resolved_at, sla_response_due_at FROM work_orders ORDER BY id'
      )
      .all()
      .map((row) => ({ ...row }))
  ).toEqual([
    {
      id: 'done',
      sla_responded_at: '2026-01-02T00:00:00.000Z',
      sla_resolved_at: '2026-01-03T00:00:00.000Z',
      sla_response_due_at: null,
    },
    {
      id: 'new',
      sla_responded_at: null,
      sla_resolved_at: null,
      sla_response_due_at: null,
    },
  ]);
  db.close();
});
