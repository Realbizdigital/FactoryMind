// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { criticalityAssessmentSchema, orderSchema } from './contracts';
import { transaction } from './database';
import { ApiError } from './errors';
import {
  assessCriticality,
  ASSET_LIMIT,
  createAsset,
  createOrder,
  IMPORT_ISSUE_LIMIT,
  IMPORT_ROW_LIMIT,
  importAssets,
  listAssets,
  patchAsset,
  type ImportRequest,
} from './operations';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
});
afterEach(() => fixture.db.close());

const run = (
  csv: string,
  options: Partial<ImportRequest> = {},
  userId = fixture.alice.id
) =>
  importAssets(
    fixture.db,
    userId,
    userId,
    { csv, dryRun: true, ...options },
    fixture.now()
  );
/** The account's assets as "path (type, location, status)", sorted. */
function tree(userId = fixture.alice.id) {
  const items = listAssets(fixture.db, userId, {
    limit: ASSET_LIMIT,
    offset: 0,
  }).items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const path = (id: string | null): string => {
    const item = id ? byId.get(id) : undefined;
    return item
      ? (item.parentId ? path(item.parentId) + ' / ' : '') + item.name
      : '';
  };
  return items
    .map(
      (item) =>
        `${path(item.id)} (${item.equipmentType}, ${item.location || '-'}, ${item.status})`
    )
    .sort();
}
const add = (name: string, parentId: string | null = null) =>
  createAsset(
    fixture.db,
    fixture.alice.id,
    {
      name,
      equipmentType: 'Line',
      location: 'Hall A',
      status: 'active',
      parentId,
    },
    fixture.now()
  );
const events = () =>
  fixture.db
    .prepare(
      'SELECT event, metadata_json FROM audit_events WHERE user_id = ? ORDER BY seq'
    )
    .all(fixture.alice.id)
    .map((row) => [String(row.event), JSON.parse(String(row.metadata_json))]);
function rejected(work: () => unknown) {
  try {
    work();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the import to be refused.');
}

describe('asset import planning', () => {
  it('previews a tree whose rows name parents further down, writing nothing', () => {
    const csv =
      '﻿Name,Equipment Type,Location,Status,Parent\r\n' +
      'Press 3,Hydraulic press,"Hall A, bay 2",Maintenance,Plant / Line 1\r\n' +
      'Line 1,Assembly line,Hall A,,Plant\r\n' +
      'Plant,Site,,,\r\n';
    const report = run(csv);
    expect(report).toMatchObject({
      kind: 'assets',
      dryRun: true,
      applied: false,
      summary: {
        rows: 3,
        create: 3,
        update: 0,
        unchanged: 0,
        invalid: 0,
        issues: 0,
      },
      rows: [
        { row: 2, key: 'Plant / Line 1 / Press 3', action: 'create' },
        { row: 3, key: 'Plant / Line 1', action: 'create' },
        { row: 4, key: 'Plant', action: 'create', changes: [] },
      ],
      issues: [],
    });
    expect(report.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tree()).toEqual([]);
    expect(events()).toEqual([]);
  });

  it('creates parents before children in one audited transaction', () => {
    const csv =
      'name,equipment_type,location,status,parent\n' +
      'Press 3,Hydraulic press,"Hall A, bay 2",Maintenance,Plant / Line 1\n' +
      'Line 1,Assembly line,Hall A,,Plant\n' +
      'Plant,Site,,,\n';
    const preview = run(csv);
    const applied = run(csv, { dryRun: false, planHash: preview.planHash! });
    expect(applied).toMatchObject({
      dryRun: false,
      applied: true,
      planHash: preview.planHash,
      summary: { create: 3 },
    });
    expect(tree()).toEqual([
      'Plant (Site, -, active)',
      'Plant / Line 1 (Assembly line, Hall A, active)',
      'Plant / Line 1 / Press 3 (Hydraulic press, Hall A, bay 2, maintenance)',
    ]);
    expect(events()).toEqual([
      ['asset.created', { source: 'import' }],
      ['asset.created', { source: 'import' }],
      ['asset.created', { source: 'import' }],
      [
        'import.applied',
        { kind: 'assets', created: 3, updated: 0, unchanged: 0 },
      ],
    ]);
    // Importing the same file again matches every row and changes nothing.
    expect(run(csv, { dryRun: false }).summary).toMatchObject({
      unchanged: 3,
      create: 0,
    });
    expect(events()).toHaveLength(4);
  });

  it('updates the asset at each path, ignoring case and keeping blank cells', () => {
    const line = add('Line 1');
    const press = add('Press 3', line.id);
    add('Press 3');
    const csv =
      'parent,name,status,location,equipment_type\n' +
      'line 1,PRESS 3,offline,,\n' +
      ',press 3,,,\n' +
      'Line 1,Press 4,,,Press\n';
    const report = run(csv);
    expect(report.rows).toEqual([
      {
        row: 2,
        key: 'line 1 / PRESS 3',
        action: 'update',
        changes: ['status'],
      },
      { row: 3, key: 'press 3', action: 'unchanged', changes: [] },
      { row: 4, key: 'Line 1 / Press 4', action: 'create', changes: [] },
    ]);
    run(csv, { dryRun: false });
    expect(tree()).toEqual([
      'Line 1 (Line, Hall A, active)',
      'Line 1 / Press 3 (Line, Hall A, offline)',
      'Line 1 / Press 4 (Press, -, active)',
      'Press 3 (Line, Hall A, active)',
    ]);
    const updated = listAssets(fixture.db, fixture.alice.id, {
      limit: 10,
      offset: 0,
    }).items.find((item) => item.id === press.id)!;
    // The stored name keeps its case; only the changed column is written.
    expect(updated).toMatchObject({
      name: 'Press 3',
      version: 2,
      status: 'offline',
    });
    expect(events().slice(-3)).toEqual([
      ['asset.updated', { version: 2, source: 'import' }],
      ['asset.created', { source: 'import' }],
      [
        'import.applied',
        { kind: 'assets', created: 1, updated: 1, unchanged: 1 },
      ],
    ]);
  });

  it('reports every problem with its row and column', () => {
    add('Twin');
    add('Twin');
    const csv = [
      'name,equipment_type,status,parent,',
      ',Pump,,,',
      'Valve 1/2,Valve,,,',
      'Pump,Pump,,Line 1 // Cell,',
      'Pump,Pump,broken,,',
      'Motor,' + 'x'.repeat(101) + ',,,',
      'Fan,,,,',
      'Gear,Gearbox,,Nowhere,',
      'Pump,Pump,,,',
      'Twin,Line,,,',
      'Child,Line,,Twin,',
      'Deep,Line,,A / B / C / D / E / F,',
      'Stray,Line,,,oops',
      'N'.repeat(121) + ',Line,,,',
    ].join('\n');
    const report = run(csv);
    expect(report.issues).toEqual([
      { row: 2, field: 'name', message: 'Required.' },
      {
        row: 3,
        field: 'name',
        message:
          'Names cannot contain "/", which separates the levels of a parent path.',
      },
      {
        row: 4,
        field: 'parent',
        message:
          'A level of this path is blank. Separate levels with "/", as in "Line 1 / Press 3".',
      },
      {
        row: 5,
        field: 'status',
        message: 'Use active, maintenance, offline or retired.',
      },
      {
        row: 6,
        field: 'equipment_type',
        message: 'Use at most 100 characters.',
      },
      { row: 7, field: 'equipment_type', message: 'Required for a new asset.' },
      {
        row: 8,
        field: 'parent',
        message: '"Nowhere" is neither in the registry nor in this file.',
      },
      { row: 9, field: 'name', message: 'Row 5 already lists "Pump".' },
      {
        row: 10,
        field: 'name',
        message:
          '2 assets are at "Twin". Rename one so that the row matches a single asset.',
      },
      {
        row: 11,
        field: 'parent',
        message:
          '2 assets are at "Twin". Rename one so that the parent is a single asset.',
      },
      {
        row: 12,
        field: 'parent',
        message: 'Asset trees have at most 6 levels; this path has 7.',
      },
      {
        row: 13,
        field: null,
        message: 'Cell 5 has a value but its column has no name in the header.',
      },
      { row: 14, field: 'name', message: 'Use at most 120 characters.' },
    ]);
    expect(report.summary).toMatchObject({ rows: 13, invalid: 13, issues: 13 });
  });

  it('reports row problems once the file parses', () => {
    const report = run(
      'name,equipment_type,parent\n,Pump,\nPump,Pump,Missing\nOk,Pump,\n'
    );
    expect(report.summary).toEqual({
      rows: 3,
      create: 1,
      update: 0,
      unchanged: 0,
      invalid: 2,
      issues: 2,
    });
    expect(report.rows.map((row) => [row.key, row.action])).toEqual([
      ['', 'invalid'],
      ['Missing / Pump', 'invalid'],
      ['Ok', 'create'],
    ]);
    expect(report.planHash).toBeNull();
  });

  it('refuses headers it cannot read', () => {
    expect(run('Name,Kind,name\nPump,Pump,Pump').issues).toEqual([
      {
        row: 1,
        field: null,
        message:
          'Unknown column "Kind". The columns are name, equipment_type, location, status, parent.',
      },
      {
        row: 1,
        field: 'name',
        message: 'The name column appears more than once.',
      },
    ]);
    for (const [separator, words] of [
      ['\t', 'tabs'],
      [';', 'semicolons'],
    ])
      expect(
        run(`name${separator}equipment_type\nPump${separator}Pump`).issues
      ).toEqual([
        {
          row: 1,
          field: null,
          message: `The header row is one cell with columns separated by ${words}. Save the sheet as comma-separated CSV (in Excel, "CSV UTF-8 (Comma delimited)") and use that file.`,
        },
      ]);
    expect(run('equipment_type\nPump').issues).toEqual([
      { row: 1, field: 'name', message: 'The name column is required.' },
    ]);
    expect(run('\r\n,,\r\n').issues[0].message).toBe(
      'The file is empty. Its first row must name the columns, as the template does.'
    );
    // A file that cannot be parsed has no rows to report on.
    expect(run('name\nPump\n"Unclosed\n').issues).toEqual([
      {
        row: 3,
        field: null,
        message: 'Row 3 opens a quoted cell that is never closed.',
      },
    ]);
    expect(run('name,equipment_type\r\n').issues).toEqual([
      {
        row: null,
        field: null,
        message: 'The file has no rows below the header.',
      },
    ]);
  });
});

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
