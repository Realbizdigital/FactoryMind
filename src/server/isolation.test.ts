// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { runAsActor } from './audit';
import {
  assessCriticality,
  closePermit,
  createAsset,
  createOrder,
  getIsolationProcedure,
  getPermit,
  issuePermit,
  listPermits,
  ORDER_PERMIT_LIMIT,
  PERMIT_LIMIT,
  patchIsolationProcedure,
  patchOrder,
  recordIsolationStep,
  type Permit,
} from './operations';
import {
  assetSchema,
  criticalityAssessmentSchema,
  isolationProcedurePatchSchema,
  isolationStepSchema,
  orderPatchSchema,
  orderSchema,
  permitFiltersSchema,
  permitSchema,
} from './contracts';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const iso = (time: number) => new Date(time).toISOString();
const POINTS = [
  {
    energyType: 'electrical',
    location: 'MCC-3, bucket 12',
    method: 'Open the main breaker, fit a personal lock and tag',
    verification: 'Press start at the local station; the press does not move',
  },
  {
    energyType: 'pneumatic',
    location: 'Supply valve V-7',
    method: 'Close and lock the valve, open the bleed',
    verification: 'Gauge PI-7 reads 0 bar',
  },
  {
    energyType: 'gravity',
    location: 'Ram',
    method: 'Lower the ram onto the safety blocks',
    verification: 'The ram rests on both blocks',
  },
];
const asset = (name = 'Press 4', owner = alice()) =>
  createAsset(
    fixture.db,
    owner,
    assetSchema.parse({ name, equipmentType: 'Press' }),
    fixture.now()
  );
function procedure(
  assetId: string,
  points: unknown[] = POINTS,
  owner = alice()
) {
  return patchIsolationProcedure(
    fixture.db,
    owner,
    assetId,
    isolationProcedurePatchSchema.parse({
      points,
      version: getIsolationProcedure(fixture.db, owner, assetId).version,
    }),
    fixture.now()
  );
}
const order = (
  assetId: string | null,
  title = 'Replace die',
  owner = alice()
) =>
  createOrder(
    fixture.db,
    owner,
    orderSchema.parse({ title, assetId }),
    fixture.now()
  );
const issue = (workOrderId: string, note = '', owner = alice()) =>
  issuePermit(
    fixture.db,
    owner,
    permitSchema.parse({ workOrderId, note }),
    fixture.now()
  );
const current = (permit: { id: string }) =>
  getPermit(fixture.db, alice(), permit.id);
const record = (
  permit: { id: string },
  position: number,
  step: string,
  by = 'Ana Ruiz'
) =>
  recordIsolationStep(
    fixture.db,
    alice(),
    permit.id,
    isolationStepSchema.parse({
      position,
      step,
      by,
      version: current(permit).version,
    }),
    fixture.now()
  );
const close = (permit: { id: string }) =>
  closePermit(
    fixture.db,
    alice(),
    permit.id,
    { version: current(permit).version },
    fixture.now()
  );
/** Apply and verify every point of a permit, in order. */
function isolate(permit: Permit) {
  for (const point of permit.isolations) {
    record(permit, point.position, 'applied');
    record(permit, point.position, 'verified');
  }
  return current(permit);
}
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
      'SELECT resource_id, metadata_json FROM audit_events WHERE user_id = ? AND event = ? ORDER BY seq'
    )
    .all(alice(), event)
    .map((row) => ({
      resourceId: row.resource_id,
      metadata: JSON.parse(String(row.metadata_json)),
    }));
const run = (sql: string, ...values: (string | number)[]) =>
  fixture.db.prepare(sql).run(...values);

describe('isolation procedures', () => {
  it('has none until saved, then keeps the ordered points under a version', () => {
    const press = asset();
    expect(getIsolationProcedure(fixture.db, alice(), press.id)).toEqual({
      assetId: press.id,
      points: [],
      version: 0,
      updatedAt: null,
    });
    const saved = procedure(press.id);
    expect(saved).toEqual({
      assetId: press.id,
      points: POINTS.map((point, index) => ({
        position: index + 1,
        ...point,
      })),
      version: 1,
      updatedAt: iso(fixture.now()),
    });
    fixture.advance(60000);
    expect(procedure(press.id, [POINTS[2], POINTS[0]]).points).toEqual([
      { position: 1, ...POINTS[2] },
      { position: 2, ...POINTS[0] },
    ]);
    // An empty list removes the procedure and keeps counting versions.
    expect(procedure(press.id, [])).toMatchObject({ points: [], version: 3 });
    expect(events('isolation_procedure.updated')).toEqual([
      { resourceId: press.id, metadata: { points: 3, version: 1 } },
      { resourceId: press.id, metadata: { points: 2, version: 2 } },
      { resourceId: press.id, metadata: { points: 0, version: 3 } },
    ]);
  });

  it("refuses stale versions and keeps each workspace's procedures to itself", () => {
    const press = asset();
    procedure(press.id);
    expect(
      code(() =>
        patchIsolationProcedure(fixture.db, alice(), press.id, {
          points: [],
          version: 0,
        })
      )
    ).toBe('VERSION_CONFLICT');
    for (const run of [
      () => getIsolationProcedure(fixture.db, fixture.bob.id, press.id),
      () =>
        patchIsolationProcedure(fixture.db, fixture.bob.id, press.id, {
          points: [],
          version: 1,
        }),
    ])
      expect(code(run)).toBe('NOT_FOUND');
    expect(getIsolationProcedure(fixture.db, alice(), press.id).version).toBe(
      1
    );
  });

  it('bounds the points in the contract and in the schema itself', () => {
    const point = POINTS[0];
    for (const body of [
      { points: [] },
      { points: Array(31).fill(point), version: 0 },
      { points: [{ ...point, energyType: 'nuclear' }], version: 0 },
      { points: [{ ...point, location: ' ' }], version: 0 },
      { points: [{ ...point, method: 'x'.repeat(301) }], version: 0 },
      { points: [{ ...point, verification: undefined }], version: 0 },
      { points: [{ ...point, lockNumber: 7 }], version: 0 },
      { points: [point], version: -1 },
    ])
      expect(
        isolationProcedurePatchSchema.safeParse(body).success,
        JSON.stringify(body).slice(0, 80)
      ).toBe(false);
    const press = asset();
    const stamp = iso(fixture.now());
    for (const points of ['{}', 'not json', JSON.stringify(Array(31).fill(1))])
      expect(() =>
        run(
          'INSERT INTO isolation_procedures (asset_id, user_id, points_json, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
          press.id,
          alice(),
          points,
          stamp,
          stamp
        )
      ).toThrow(/CHECK constraint/);
  });
});

describe('permits', () => {
  it('issues a numbered permit that copies the procedure for open work', () => {
    const press = asset();
    procedure(press.id);
    const work = order(press.id);
    const issued = issue(work.id, 'Die change on night shift');
    expect(issued).toEqual({
      id: issued.id,
      number: 'PTW-000001',
      workOrderId: work.id,
      workOrderTitle: 'Replace die',
      assetId: press.id,
      assetName: 'Press 4',
      riskClass: null,
      procedureVersion: 1,
      status: 'issued',
      note: 'Die change on night shift',
      issuedAt: iso(fixture.now()),
      issuedByName: 'alice',
      closedAt: null,
      closedByName: null,
      isolations: POINTS.map((point, index) => ({
        position: index + 1,
        ...point,
        applied: null,
        verified: null,
        removed: null,
      })),
      isolated: false,
      restored: true,
      version: 1,
      updatedAt: iso(fixture.now()),
    });
    expect(events('permit.issued')).toEqual([
      {
        resourceId: issued.id,
        metadata: {
          number: 'PTW-000001',
          workOrderId: work.id,
          assetId: press.id,
          points: 3,
          riskClass: null,
        },
      },
    ]);
    // The permit keeps the points it was issued with when the procedure changes later.
    close(issued);
    procedure(press.id, [POINTS[0]]);
    expect(current(issued).isolations).toHaveLength(3);
    expect(issue(work.id)).toMatchObject({
      number: 'PTW-000002',
      procedureVersion: 2,
      isolations: [{ position: 1, energyType: 'electrical' }],
    });
  });

  it('records the class of the asset as it was assessed when the permit was issued', () => {
    const press = asset();
    procedure(press.id);
    const assess = (likelihood: number, version: number) =>
      assessCriticality(
        fixture.db,
        alice(),
        press.id,
        criticalityAssessmentSchema.parse({
          safety: 5,
          environment: 1,
          production: 3,
          cost: 2,
          likelihood,
          version,
        }),
        fixture.now()
      );
    assess(4, 0);
    const issued = issue(order(press.id).id);
    expect(issued.riskClass).toBe('A');
    expect(events('permit.issued')[0].metadata.riskClass).toBe('A');
    // A reassessment while the work goes on leaves the record as it was issued.
    assess(1, 1);
    expect(current(issued).riskClass).toBe('A');
    expect(
      listPermits(fixture.db, alice(), permitFiltersSchema.parse({})).items[0]
        .riskClass
    ).toBe('A');
  });

  it('issues only for open work on an asset with a procedure, one at a time', () => {
    const press = asset();
    const bare = asset('Bench grinder');
    procedure(press.id);
    procedure(bare.id, []);
    expect(code(() => issue(order(null).id))).toBe('NO_ISOLATION_PROCEDURE');
    expect(code(() => issue(order(bare.id).id))).toBe('NO_ISOLATION_PROCEDURE');
    const work = order(press.id);
    issue(work.id);
    expect(code(() => issue(work.id))).toBe('PERMIT_OPEN');
    const cancelled = order(press.id, 'Cancelled job');
    patchOrder(
      fixture.db,
      alice(),
      cancelled.id,
      orderPatchSchema.parse({ status: 'cancelled', version: 1 }),
      { closesPermits: true },
      fixture.now()
    );
    expect(code(() => issue(cancelled.id))).toBe('ORDER_CLOSED');
    // Work already started before the procedure existed can still be put under a permit.
    const started = order(bare.id, 'Started earlier');
    patchOrder(
      fixture.db,
      alice(),
      started.id,
      orderPatchSchema.parse({ status: 'in_progress', version: 1 }),
      { closesPermits: true },
      fixture.now()
    );
    procedure(bare.id);
    expect(issue(started.id).status).toBe('issued');
    // Another workspace's work order and permits are as unknown as missing ones.
    expect(code(() => issue(work.id, '', fixture.bob.id))).toBe('NOT_FOUND');
    const permit = listPermits(
      fixture.db,
      alice(),
      permitFiltersSchema.parse({ workOrderId: work.id })
    ).items[0];
    expect(code(() => getPermit(fixture.db, fixture.bob.id, permit.id))).toBe(
      'NOT_FOUND'
    );
  });

  it('applies in order, verifies applied points and removes in reverse, recording who and when', () => {
    const press = asset();
    procedure(press.id);
    const permit = issue(order(press.id).id);
    expect(code(() => record(permit, 2, 'applied'))).toBe('ISOLATION_SEQUENCE');
    expect(code(() => record(permit, 1, 'verified'))).toBe(
      'ISOLATION_SEQUENCE'
    );
    const opened = fixture.now();
    record(permit, 1, 'applied', 'Ana Ruiz');
    fixture.advance(60000);
    // A member records the next steps under their own account.
    runAsActor(fixture.bob.id, () => record(permit, 1, 'verified', 'Ben Ode'));
    expect(code(() => record(permit, 1, 'applied'))).toBe('ISOLATION_SEQUENCE');
    record(permit, 2, 'applied');
    record(permit, 3, 'applied');
    record(permit, 3, 'verified');
    expect(current(permit).isolated).toBe(false);
    const done = record(permit, 2, 'verified');
    expect(done).toMatchObject({ isolated: true, restored: false, version: 7 });
    expect(done.isolations[0]).toMatchObject({
      applied: { by: 'Ana Ruiz', at: iso(opened), recordedBy: 'alice' },
      verified: {
        by: 'Ben Ode',
        at: iso(opened + 60000),
        recordedBy: 'bob',
      },
      removed: null,
    });
    expect(code(() => record(permit, 1, 'removed'))).toBe('ISOLATION_SEQUENCE');
    expect(record(permit, 3, 'removed').isolated).toBe(false);
    expect(code(() => record(permit, 3, 'verified'))).toBe(
      'ISOLATION_SEQUENCE'
    );
    record(permit, 2, 'removed');
    expect(record(permit, 1, 'removed')).toMatchObject({
      isolated: false,
      restored: true,
    });
    expect(
      fixture.db
        .prepare(
          "SELECT event, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event LIKE 'permit.isolation_%' ORDER BY seq LIMIT 2"
        )
        .all(alice())
        .map((row) => ({ ...row }))
    ).toEqual([
      {
        event: 'permit.isolation_applied',
        metadata_json: JSON.stringify({
          number: 'PTW-000001',
          position: 1,
          energyType: 'electrical',
        }),
        actor_id: null,
      },
      {
        event: 'permit.isolation_verified',
        metadata_json: JSON.stringify({
          number: 'PTW-000001',
          position: 1,
          energyType: 'electrical',
        }),
        actor_id: fixture.bob.id,
      },
    ]);
    // Nobody's name reaches the audit log.
    expect(
      JSON.stringify(events('permit.isolation_applied')) +
        JSON.stringify(events('permit.isolation_verified'))
    ).not.toMatch(/Ana|Ben/);
  });

  it('refuses stale versions, unknown points and steps on closed permits', () => {
    const press = asset();
    procedure(press.id);
    const permit = issue(order(press.id).id);
    const step = (version: number, position = 1) =>
      recordIsolationStep(
        fixture.db,
        alice(),
        permit.id,
        { position, step: 'applied', by: 'Ana', version },
        fixture.now()
      );
    expect(code(() => step(2))).toBe('VERSION_CONFLICT');
    expect(code(() => step(1, 4))).toBe('NOT_FOUND');
    step(1);
    expect(code(() => step(1))).toBe('VERSION_CONFLICT');
    expect(
      code(() =>
        recordIsolationStep(
          fixture.db,
          fixture.bob.id,
          permit.id,
          { position: 2, step: 'applied', by: 'Ana', version: 2 },
          fixture.now()
        )
      )
    ).toBe('NOT_FOUND');
    record(permit, 1, 'removed');
    close(permit);
    expect(code(() => record(permit, 2, 'applied'))).toBe('PERMIT_CLOSED');
    expect(code(() => close(permit))).toBe('PERMIT_CLOSED');
    for (const body of [
      { position: 0, step: 'applied', by: 'Ana', version: 1 },
      { position: 1, step: 'locked', by: 'Ana', version: 1 },
      { position: 1, step: 'applied', by: ' ', version: 1 },
      { position: 1, step: 'applied', by: 'x'.repeat(81), version: 1 },
      { position: 1, step: 'applied', by: 'Ana' },
    ])
      expect(isolationStepSchema.safeParse(body).success).toBe(false);
  });

  it('closes only once every applied isolation is removed, then frees the procedure', () => {
    const press = asset();
    procedure(press.id);
    const work = order(press.id);
    const permit = isolate(issue(work.id));
    expect(code(() => procedure(press.id, [POINTS[0]]))).toBe('PERMIT_OPEN');
    record(permit, 3, 'removed');
    expect(code(() => close(permit))).toBe('ISOLATION_APPLIED');
    record(permit, 2, 'removed');
    record(permit, 1, 'removed');
    fixture.advance(60000);
    const closed = runAsActor(fixture.bob.id, () => close(permit));
    expect(closed).toMatchObject({
      status: 'closed',
      closedAt: iso(fixture.now()),
      closedByName: 'bob',
      isolated: false,
      restored: true,
    });
    expect(events('permit.closed')).toEqual([
      {
        resourceId: permit.id,
        metadata: { number: 'PTW-000001', workOrderId: work.id },
      },
    ]);
    expect(procedure(press.id, [POINTS[0]]).version).toBe(2);
    // A permit nobody applied anything under can be withdrawn the same way.
    const unused = issue(work.id);
    expect(close(unused).status).toBe('closed');
  });

  it('lists permits newest first by status, asset and work order', () => {
    const press = asset();
    const lathe = asset('Lathe 2');
    procedure(press.id);
    procedure(lathe.id, [POINTS[0]]);
    const die = order(press.id);
    const first = issue(die.id);
    close(first);
    const second = issue(die.id);
    const turning = issue(order(lathe.id, 'Change chuck').id);
    const list = (filters: Record<string, unknown> = {}, owner = alice()) =>
      listPermits(fixture.db, owner, permitFiltersSchema.parse(filters));
    expect(list().items.map((item) => item.number)).toEqual([
      'PTW-000003',
      'PTW-000002',
      'PTW-000001',
    ]);
    expect(list({ status: 'issued' }).items.map((item) => item.id)).toEqual([
      turning.id,
      second.id,
    ]);
    expect(list({ workOrderId: die.id, limit: 1 })).toMatchObject({
      items: [{ id: second.id }],
      total: 2,
      limit: 1,
      offset: 0,
    });
    expect(list({ assetId: lathe.id, status: 'closed' }).total).toBe(0);
    expect(list({}, fixture.bob.id).total).toBe(0);
  });

  it('bounds the permits of a work order and of an account', () => {
    const press = asset();
    procedure(press.id, [POINTS[0]]);
    const work = order(press.id);
    for (let index = 0; index < ORDER_PERMIT_LIMIT; index += 1)
      close(issue(work.id));
    expect(code(() => issue(work.id))).toBe('PERMIT_LIMIT');
    const stamp = iso(fixture.now());
    run(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO permits (id, user_id, number, work_order_id, asset_id, procedure_version, status, note, issued_by, closed_by, closed_at, version, created_at, updated_at) SELECT lower(hex(randomblob(16))), ?, 100 + i, ?, ?, 1, 'closed', '', ?, ?, ?, 2, ?, ? FROM n",
      PERMIT_LIMIT - ORDER_PERMIT_LIMIT,
      alice(),
      work.id,
      press.id,
      alice(),
      alice(),
      stamp,
      stamp,
      stamp
    );
    expect(code(() => issue(order(press.id, 'Another').id))).toBe(
      'STORAGE_LIMIT'
    );
  });
});

describe('schema guarantees', () => {
  /** An asset with a procedure, an open order on it and a permit for that order. */
  function setup() {
    const press = asset();
    procedure(press.id);
    const work = order(press.id);
    return { press, work, permit: issue(work.id) };
  }
  const start = (id: string) =>
    run("UPDATE work_orders SET status = 'in_progress' WHERE id = ?", id);

  it('starts work on an asset with a procedure only under a fully isolated permit', () => {
    const press = asset();
    procedure(press.id);
    const work = order(press.id);
    expect(() => start(work.id)).toThrow(/starts only under a permit/);
    const permit = issue(work.id);
    record(permit, 1, 'applied');
    record(permit, 1, 'verified');
    expect(() => start(work.id)).toThrow(/starts only under a permit/);
    for (const position of [2, 3]) {
      record(permit, position, 'applied');
      record(permit, position, 'verified');
    }
    expect(start(work.id).changes).toBe(1);
    // Removing an isolation does not stop work already started, but a new start needs
    // a permit that isolates the asset again.
    run("UPDATE work_orders SET status = 'open' WHERE id = ?", work.id);
    record(permit, 3, 'removed');
    expect(() => start(work.id)).toThrow(/starts only under a permit/);
    const stamp = iso(fixture.now());
    for (const status of ['in_progress', 'completed'])
      expect(() =>
        run(
          "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, version, created_at, updated_at) VALUES (?, ?, ?, 'Seeded', '', 'low', ?, 1, ?, ?)",
          randomUUID(),
          alice(),
          press.id,
          status,
          stamp,
          stamp
        )
      ).toThrow(/opened first/);
  });

  it('holds work with a permit in force to its asset and to open or in-progress status', () => {
    const { work } = setup();
    const lathe = asset('Lathe 2');
    for (const status of ['completed', 'cancelled'])
      expect(() =>
        run('UPDATE work_orders SET status = ? WHERE id = ?', status, work.id)
      ).toThrow(/stays open or in progress/);
    expect(() =>
      run('UPDATE work_orders SET asset_id = ? WHERE id = ?', lathe.id, work.id)
    ).toThrow(/stays open or in progress/);
    expect(() =>
      run('UPDATE work_orders SET asset_id = NULL WHERE id = ?', work.id)
    ).toThrow(/stays open or in progress/);
    // Other edits go through.
    expect(
      run("UPDATE work_orders SET title = 'Renamed' WHERE id = ?", work.id)
        .changes
    ).toBe(1);
  });

  it('keeps permits and their isolation records as they were written', () => {
    const { press, permit } = setup();
    record(permit, 1, 'applied');
    for (const status of ['closed', 'cancelled'])
      expect(() =>
        run(
          'UPDATE permits SET status = ?, closed_at = ?, closed_by = ? WHERE id = ?',
          status,
          iso(fixture.now()),
          alice(),
          permit.id
        )
      ).toThrow(/every applied isolation is removed/);
    for (const sql of [
      "UPDATE permit_isolations SET applied_by = 'Someone else' WHERE position = 1",
      'UPDATE permit_isolations SET applied_at = NULL, applied_by = NULL, applied_recorder = NULL WHERE position = 1',
      "UPDATE permit_isolations SET method = 'Skip it' WHERE position = 2",
      'UPDATE permit_isolations SET position = 9 WHERE position = 3',
    ])
      expect(() => run(sql), sql).toThrow(/written once/);
    expect(() =>
      run(
        "UPDATE isolation_procedures SET points_json = '[]' WHERE asset_id = ?",
        press.id
      )
    ).toThrow(/does not change while a permit/);
    expect(() =>
      run('DELETE FROM isolation_procedures WHERE asset_id = ?', press.id)
    ).toThrow(/does not change while a permit/);
    expect(() =>
      run('DELETE FROM permit_isolations WHERE permit_id = ?', permit.id)
    ).toThrow(/kept with their permit/);
    record(permit, 1, 'removed');
    close(permit);
    for (const sql of [
      "UPDATE permits SET status = 'issued', closed_at = NULL, closed_by = NULL",
      "UPDATE permits SET note = 'Edited later'",
    ])
      expect(() => run(sql), sql).toThrow(/does not change/);
    expect(() =>
      run(
        "UPDATE permit_isolations SET verified_by = 'Late', verified_at = ?, verified_recorder = ? WHERE position = 2",
        iso(fixture.now()),
        alice()
      )
    ).toThrow(/written once/);
    expect(() => run('DELETE FROM permits')).toThrow(/kept as a record/);
  });
});
