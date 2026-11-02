// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { criticalityAssessmentSchema, orderSchema } from './contracts';
import { transaction } from './database';
import {
  assessCriticality,
  ASSET_LIMIT,
  createOrder,
  IMPORT_ISSUE_LIMIT,
  IMPORT_ROW_LIMIT,
  listAssets,
  patchAsset,
} from './operations';
import {
  add,
  fixture,
  rejected,
  run,
  setupAssetImportFixture,
  tree,
} from './asset-import.fixtures';

setupAssetImportFixture();

describe('asset import limits and concurrency', () => {
  it('bounds the rows of a file and the issues of a report', () => {
    const rows = Array.from(
      { length: IMPORT_ROW_LIMIT + 1 },
      (_, index) => `Pump ${index},Pump`
    );
    expect(run(['name,equipment_type', ...rows].join('\n')).issues).toEqual([
      {
        row: null,
        field: null,
        message:
          'An import takes at most 1,000 rows below the header. Split the file.',
      },
    ]);
    const bad = rows.slice(0, IMPORT_ROW_LIMIT).map((row) => row + ',broken');
    const report = run(['name,equipment_type,status', ...bad].join('\n'));
    expect(report.summary.issues).toBe(IMPORT_ROW_LIMIT);
    expect(report.issues).toHaveLength(IMPORT_ISSUE_LIMIT);
    expect(report.rows).toHaveLength(IMPORT_ROW_LIMIT);
  });

  it('stops at the account asset limit on the first row past it', () => {
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      const insert = fixture.db.prepare(
        "INSERT INTO assets (id, user_id, name, equipment_type, location, status, created_at, updated_at) VALUES (?, ?, ?, 'Filler', '', 'active', ?, ?)"
      );
      for (let index = 0; index < ASSET_LIMIT - 2; index += 1)
        insert.run(
          randomUUID(),
          fixture.alice.id,
          'Filler ' + index,
          stamp,
          stamp
        );
    });
    const report = run(
      'name,equipment_type\nFiller 1,Filler\nA,Pump\nB,Pump\nC,Pump\nD,Pump'
    );
    expect(report.issues).toEqual([
      {
        row: 5,
        field: null,
        message:
          'The file creates 4 assets, but the account has room for 2 more (the limit is 1,000).',
      },
    ]);
    expect(report.rows.map((row) => row.action)).toEqual([
      'unchanged',
      'create',
      'create',
      'invalid',
      'create',
    ]);
  });

  it('re-validates when applying and writes nothing when a row fails', () => {
    const csv = 'name,equipment_type,parent\nPump,Pump,\nValve,Valve,Pump\n';
    const preview = run(csv);
    // Another planner adds a second "Pump" between the preview and the import.
    add('Pump');
    add('Pump');
    const error = rejected(() =>
      run(csv, { dryRun: false, planHash: preview.planHash! })
    );
    expect(error).toMatchObject({
      status: 400,
      code: 'IMPORT_INVALID',
      message: 'The file has 2 issues, so nothing was imported.',
      details: {
        issues: [
          {
            row: 2,
            field: 'name',
            message:
              '2 assets are at "Pump". Rename one so that the row matches a single asset.',
          },
          {
            row: 3,
            field: 'parent',
            message:
              '2 assets are at "Pump". Rename one so that the parent is a single asset.',
          },
        ],
      },
    });
    expect(tree()).toHaveLength(2);
  });

  it('refuses a plan that changed since the dry run it was reviewed in', () => {
    const line = add('Line 1');
    const csv = 'name,status\nLine 1,offline\n';
    const preview = run(csv);
    // An unrelated edit to a row's asset still changes what the import would write.
    patchAsset(
      fixture.db,
      fixture.alice.id,
      line.id,
      { location: 'Hall B', version: 1 },
      fixture.now()
    );
    const stale = rejected(() =>
      run(csv, { dryRun: false, planHash: preview.planHash! })
    );
    expect(stale).toMatchObject({ status: 409, code: 'PLAN_CHANGED' });
    expect(stale.message).toContain('The assets changed since the dry run');
    expect(tree()).toEqual(['Line 1 (Line, Hall B, active)']);
    const fresh = run(csv);
    expect(fresh.planHash).not.toBe(preview.planHash);
    run(csv, { dryRun: false, planHash: fresh.planHash! });
    expect(tree()).toEqual(['Line 1 (Line, Hall B, offline)']);
  });

  it('matches only the importing account’s assets', () => {
    add('Line 1');
    const report = run(
      'name,equipment_type,parent\nPress,Press,Line 1\n',
      {},
      fixture.bob.id
    );
    expect(report.issues).toEqual([
      {
        row: 2,
        field: 'parent',
        message: '"Line 1" is neither in the registry nor in this file.',
      },
    ]);
    run(
      'name,equipment_type\nLine 1,Line\n',
      { dryRun: false },
      fixture.bob.id
    );
    expect(tree(fixture.bob.id)).toEqual(['Line 1 (Line, -, active)']);
    expect(tree()).toEqual(['Line 1 (Line, Hall A, active)']);
  });
});

describe('asset import and criticality', () => {
  const assess = (assetId: string) =>
    assessCriticality(
      fixture.db,
      fixture.alice.id,
      assetId,
      criticalityAssessmentSchema.parse({
        safety: 5,
        environment: 2,
        production: 3,
        cost: 1,
        likelihood: 3,
        version: 0,
      }),
      fixture.now()
    );
  const openWork = (assetId: string) =>
    createOrder(
      fixture.db,
      fixture.alice.id,
      orderSchema.parse({ title: 'Inspect', assetId }),
      fixture.now()
    );

  it('keeps assessments, and the priority they set, on the assets it updates', () => {
    const press = add('Press 3');
    const csv =
      'name,equipment_type,location,parent\n' +
      'Press 3,,Hall B,\n' +
      'Die 1,Die,,Press 3\n';
    const preview = run(csv);
    // An assessment is not part of what an import writes, so the plan still holds.
    assess(press.id);
    run(csv, { dryRun: false, planHash: preview.planHash! });
    const assets = listAssets(fixture.db, fixture.alice.id, {
      limit: 10,
      offset: 0,
    }).items;
    const die = assets.find((item) => item.name === 'Die 1')!;
    expect(assets.find((item) => item.id === press.id)).toMatchObject({
      location: 'Hall B',
      version: 2,
      criticality: { riskClass: 'A', version: 1 },
    });
    expect(die.criticality).toBeNull();
    expect(
      listAssets(fixture.db, fixture.alice.id, {
        limit: 10,
        offset: 0,
        riskClass: 'A',
      }).items.map((item) => item.id)
    ).toEqual([press.id]);
    expect(
      [openWork(press.id), openWork(die.id)].map((o) => o.priority)
    ).toEqual(['high', 'medium']);
  });
});
