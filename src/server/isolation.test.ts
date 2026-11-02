// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getIsolationProcedure, patchIsolationProcedure } from './operations';
import { isolationProcedurePatchSchema } from './contracts';
import {
  alice,
  asset,
  close,
  code,
  events,
  fixture,
  iso,
  issue,
  order,
  POINTS,
  procedure,
  record,
  run,
  setupIsolationFixture,
} from './isolation.fixtures';

setupIsolationFixture();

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
