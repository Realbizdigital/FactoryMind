// @vitest-environment node
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { migrateDatabase, migrations } from './database';
import {
  configureWebhookDispatch,
  createOrder,
  createSchedule,
  getOrder,
  listSlaTargets,
  patchOrder,
  patchSlaTarget,
  runSchedules,
  type SlaPriority,
  type WorkOrder,
} from './operations';
import {
  orderPatchSchema,
  orderSchema,
  scheduleSchema,
  slaTargetPatchSchema,
} from './contracts';

const HOUR = 3600000;
let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  // Clocks are measured on the fixture's time, never by the background dispatcher.
  restore = configureWebhookDispatch({ automatic: false });
});
afterEach(() => {
  restore();
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const iso = (time: number) => new Date(time).toISOString();
const targets = (owner = alice()) => listSlaTargets(fixture.db, owner).items;
function setTargets(
  priority: SlaPriority,
  responseHours: number | null,
  resolutionHours: number | null,
  owner = alice()
) {
  const version = targets(owner).find(
    (item) => item.priority === priority
  )!.version;
  return patchSlaTarget(
    fixture.db,
    owner,
    priority,
    slaTargetPatchSchema.parse({ responseHours, resolutionHours, version }),
    fixture.now()
  );
}
const open = (input: Record<string, unknown>) =>
  createOrder(
    fixture.db,
    alice(),
    orderSchema.parse({ title: 'Pump leaking', ...input }),
    fixture.now()
  );
const read = (order: WorkOrder) =>
  getOrder(fixture.db, alice(), order.id, fixture.now());
const patch = (order: WorkOrder, changes: Record<string, unknown>) =>
  patchOrder(
    fixture.db,
    alice(),
    order.id,
    orderPatchSchema.parse({ ...changes, version: read(order).version }),
    { closesPermits: true },
    fixture.now()
  );
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};
const events = (event: string) =>
  fixture.db
    .prepare(
      'SELECT metadata_json FROM audit_events WHERE user_id = ? AND event = ? ORDER BY seq'
    )
    .all(alice(), event)
    .map((row) => JSON.parse(String(row.metadata_json)));

describe('service-level targets', () => {
  it('lists every priority, most urgent first, with no targets until they are set', () => {
    expect(targets()).toEqual(
      ['critical', 'high', 'medium', 'low'].map((priority) => ({
        priority,
        responseHours: null,
        resolutionHours: null,
        version: 0,
        updatedAt: null,
      }))
    );
  });

  it('sets, changes and clears targets with version checks and audits each change', () => {
    expect(setTargets('critical', 1, 8)).toEqual({
      priority: 'critical',
      responseHours: 1,
      resolutionHours: 8,
      version: 1,
      updatedAt: iso(fixture.now()),
    });
    // A second writer that read the priority before the first save is refused.
    expect(
      code(() =>
        patchSlaTarget(fixture.db, alice(), 'critical', {
          responseHours: 2,
          version: 0,
        })
      )
    ).toBe('VERSION_CONFLICT');
    fixture.advance(HOUR);
    const cleared = patchSlaTarget(
      fixture.db,
      alice(),
      'critical',
      { resolutionHours: null, version: 1 },
      fixture.now()
    );
    expect(cleared).toMatchObject({
      responseHours: 1,
      resolutionHours: null,
      version: 2,
      updatedAt: iso(fixture.now()),
    });
    expect(targets()[0]).toEqual(cleared);
    expect(events('sla_target.updated')).toEqual([
      {
        priority: 'critical',
        responseHours: 1,
        resolutionHours: 8,
        version: 1,
      },
      {
        priority: 'critical',
        responseHours: 1,
        resolutionHours: null,
        version: 2,
      },
    ]);
  });

  it('keeps the response target within the resolution target, the stored one included', () => {
    expect(code(() => setTargets('high', 10, 8))).toBe('INVALID_SLA_TARGET');
    setTargets('high', 2, 8);
    expect(
      code(() =>
        patchSlaTarget(fixture.db, alice(), 'high', {
          responseHours: 9,
          version: 1,
        })
      )
    ).toBe('INVALID_SLA_TARGET');
    expect(targets()[1]).toMatchObject({ responseHours: 2, version: 1 });
    // Equal targets are allowed: the work must be started and finished in the same time.
    expect(setTargets('high', 8, 8).version).toBe(2);
  });

  it('enforces the bounds in the contract and in the schema itself', () => {
    for (const body of [
      { version: 0 },
      { responseHours: 0.2, version: 0 },
      { resolutionHours: 8760.5, version: 0 },
      { responseHours: 1, version: -1 },
      { responseHours: 1, version: 1.5 },
      { responseHours: 1, version: 0, priority: 'high' },
    ])
      expect(
        slaTargetPatchSchema.safeParse(body).success,
        JSON.stringify(body)
      ).toBe(false);
    const stamp = iso(fixture.now());
    const insert = fixture.db.prepare(
      'INSERT INTO sla_targets (user_id, priority, response_hours, resolution_hours, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
    );
    for (const [priority, response, resolution] of [
      ['urgent', 1, 2],
      ['high', 0.1, 2],
      ['high', 3, 2],
      ['high', 1, 9000],
    ])
      expect(() =>
        insert.run(alice(), priority, response, resolution, stamp, stamp)
      ).toThrow(/CHECK constraint/);
  });

  it("keeps each workspace's targets to itself", () => {
    setTargets('critical', 1, 4);
    setTargets('critical', 2, 8, fixture.bob.id);
    expect(targets()[0]).toMatchObject({ responseHours: 1, version: 1 });
    expect(targets(fixture.bob.id)[0]).toMatchObject({
      responseHours: 2,
      version: 1,
    });
  });
});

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

describe('service-level targets API', () => {
  const PASSWORD = 'Test-only-password-2026';
  async function data(response: Response | Promise<Response>) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBeLessThan(300);
    return (await value.json()).data;
  }
  async function refused(
    response: Response | Promise<Response>,
    status: number,
    errorCode?: string
  ) {
    const value = await response;
    expect(value.status, await value.clone().text()).toBe(status);
    if (errorCode) expect((await value.json()).error.code).toBe(errorCode);
  }
  const as =
    (cookie: string) =>
    (
      path: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST'
    ) =>
      fixture.request(path, {
        method,
        cookie,
        ...(body === undefined ? {} : { body }),
      });
  const owner = () => as(fixture.alice.cookie);
  const bob = () => as(fixture.bob.cookie);
  async function token(scopes: string[]) {
    const minted = await data(
      owner()('/auth/tokens', {
        name: scopes.join(' '),
        password: PASSWORD,
        scopes,
        expiresInDays: 1,
      })
    );
    return (path: string, body?: unknown, method = 'GET') =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        method,
        ...(body === undefined ? {} : { body }),
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
  }
  /** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
  async function invite(role: string) {
    const invitation = await data(
      owner()('/account/team/invitations', { role, expiresInDays: 3 })
    );
    await data(bob()('/account/memberships/accept', { code: invitation.code }));
    await data(
      bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
  }
  const set = (
    call: ReturnType<typeof as>,
    priority: string,
    body: Record<string, unknown>
  ) => call('/sla/targets/' + priority, body, 'PATCH');

  it('lets planners set targets that every role reads, recorded under their name', async () => {
    await invite('planner');
    const saved = await data(
      set(bob(), 'critical', {
        responseHours: 0.5,
        resolutionHours: 4,
        version: 0,
      })
    );
    expect(saved).toMatchObject({
      priority: 'critical',
      responseHours: 0.5,
      resolutionHours: 4,
      version: 1,
    });
    expect((await data(owner()('/sla/targets'))).items[0]).toEqual(saved);
    expect(
      fixture.db
        .prepare(
          "SELECT actor_id FROM audit_events WHERE user_id = ? AND event = 'sla_target.updated'"
        )
        .get(alice())!.actor_id
    ).toBe(fixture.bob.id);
    for (const role of ['technician', 'viewer']) {
      await data(
        owner()('/account/team/members/' + fixture.bob.id, { role }, 'PATCH')
      );
      expect((await data(bob()('/sla/targets'))).items[0].version).toBe(1);
      await refused(
        set(bob(), 'critical', { responseHours: 1, version: 1 }),
        403,
        'ROLE_FORBIDDEN'
      );
    }
  });

  it('reads with work-orders:read and changes with assets:write tokens', async () => {
    const reader = await token(['work-orders:read']);
    const writer = await token(['assets:write']);
    expect(
      (
        await data(
          writer(
            '/sla/targets/high',
            { resolutionHours: 24, version: 0 },
            'PATCH'
          )
        )
      ).version
    ).toBe(1);
    expect((await data(reader('/sla/targets'))).items[1]).toMatchObject({
      priority: 'high',
      responseHours: null,
      resolutionHours: 24,
    });
    await refused(
      reader('/sla/targets/high', { resolutionHours: 8, version: 1 }, 'PATCH'),
      403,
      'INSUFFICIENT_SCOPE'
    );
    await refused(writer('/sla/targets'), 403, 'INSUFFICIENT_SCOPE');
  });

  it('validates the priority, the body and the pair of targets', async () => {
    for (const priority of ['urgent', 'CRITICAL'])
      await refused(
        set(owner(), priority, { responseHours: 1, version: 0 }),
        400,
        'VALIDATION_ERROR'
      );
    for (const body of [
      {},
      { version: 0 },
      { responseHours: 0, version: 0 },
      { responseHours: '2', version: 0 },
      { resolutionHours: 9000, version: 0 },
      { responseHours: 1 },
      { responseHours: 1, version: 0, active: true },
    ])
      await refused(set(owner(), 'low', body), 400, 'VALIDATION_ERROR');
    await refused(
      set(owner(), 'low', {
        responseHours: 48,
        resolutionHours: 24,
        version: 0,
      }),
      400,
      'INVALID_SLA_TARGET'
    );
    await refused(
      owner()('/sla/targets', { responseHours: 1, version: 0 }, 'PATCH'),
      405
    );
  });

  it('keeps targets to their workspace and refuses stale versions', async () => {
    await data(
      set(owner(), 'medium', {
        responseHours: 8,
        resolutionHours: 48,
        version: 0,
      })
    );
    expect((await data(bob()('/sla/targets'))).items[2]).toMatchObject({
      priority: 'medium',
      responseHours: null,
      version: 0,
    });
    // Bob's first save creates his own targets and leaves Alice's alone.
    await data(set(bob(), 'medium', { responseHours: 1, version: 0 }));
    expect((await data(owner()('/sla/targets'))).items[2]).toMatchObject({
      responseHours: 8,
      version: 1,
    });
    await refused(
      set(owner(), 'medium', { responseHours: 4, version: 0 }),
      409,
      'VERSION_CONFLICT'
    );
    await refused(
      set(owner(), 'medium', { responseHours: 4, version: 2 }),
      409,
      'VERSION_CONFLICT'
    );
  });

  it('names the member who reclassified running work and refuses it after a breach', async () => {
    await data(
      set(owner(), 'critical', {
        responseHours: 1,
        resolutionHours: 4,
        version: 0,
      })
    );
    await invite('technician');
    const first = await data(
      bob()('/work-orders', { title: 'Guard rattling', priority: 'critical' })
    );
    const planned = await data(
      bob()(
        '/work-orders/' + first.id,
        { maintenanceType: 'inspection', version: first.version },
        'PATCH'
      )
    );
    expect(planned.sla).toEqual({ response: null, resolution: null });
    expect(
      fixture.db
        .prepare(
          "SELECT resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event = 'work_order.reclassified'"
        )
        .all(alice())
        .map((row) => ({
          ...row,
          metadata_json: JSON.parse(String(row.metadata_json)),
        }))
    ).toEqual([
      {
        resource_id: first.id,
        metadata_json: {
          maintenanceType: 'inspection',
          previousMaintenanceType: null,
          responseClockStopped: true,
          resolutionClockStopped: true,
        },
        actor_id: fixture.bob.id,
      },
    ]);
    const second = await data(
      bob()('/work-orders', { title: 'Belt slipping', priority: 'critical' })
    );
    fixture.advance(HOUR + 1);
    await refused(
      bob()(
        '/work-orders/' + second.id,
        { maintenanceType: 'preventive', version: second.version },
        'PATCH'
      ),
      409,
      'SLA_BREACHED'
    );
    expect(
      (await data(owner()('/work-orders/' + second.id))).sla
    ).toMatchObject({
      response: { state: 'breached' },
      resolution: { state: 'on_track' },
    });
  });

  it('starts the clocks of orders opened through the API and accepted requests', async () => {
    await data(
      set(owner(), 'high', {
        responseHours: 2,
        resolutionHours: 24,
        version: 0,
      })
    );
    const order = await data(
      owner()('/work-orders', { title: 'Seal failed', priority: 'high' })
    );
    expect(order.sla.response).toMatchObject({
      targetHours: 2,
      state: 'on_track',
    });
    const request = await data(
      owner()('/work-requests', {
        title: 'Smoke from motor',
        urgency: 'urgent',
      })
    );
    const accepted = await data(
      owner()(`/work-requests/${request.id}/accept`, { version: 1 })
    );
    expect(accepted.workOrder).toMatchObject({
      priority: 'high',
      maintenanceType: 'corrective',
      sla: { resolution: { targetHours: 24, state: 'on_track' } },
    });
    fixture.advance(3 * HOUR);
    const [listed] = (await data(owner()('/work-orders?priority=high&limit=1')))
      .items;
    expect(listed.sla.response.state).toBe('breached');
  });
});
