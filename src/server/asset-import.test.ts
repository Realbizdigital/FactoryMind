// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { listAssets } from './operations';
import {
  add,
  events,
  fixture,
  run,
  setupAssetImportFixture,
  tree,
} from './asset-import.fixtures';

setupAssetImportFixture();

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
