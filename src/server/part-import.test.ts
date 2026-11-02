// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { transaction } from './database';
import { ApiError } from './errors';
import {
  createPart,
  importParts,
  listPartTransactions,
  listParts,
  moveStock,
  PART_LIMIT,
  PART_TRANSACTION_LIMIT,
  patchPart,
  type ImportRequest,
} from './operations';
import { partFiltersSchema, type PartInput } from './contracts';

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
  importParts(
    fixture.db,
    userId,
    userId,
    { csv, dryRun: true, ...options },
    fixture.now()
  );
const parts = (userId = fixture.alice.id) =>
  listParts(fixture.db, userId, partFiltersSchema.parse({ limit: 100 })).items;
const part = (sku: string) => parts().find((item) => item.sku === sku)!;
const add = (input: Partial<PartInput> & { sku: string }) =>
  createPart(
    fixture.db,
    fixture.alice.id,
    {
      name: 'Bearing',
      unit: 'each',
      unitCost: 10,
      initialQuantity: 0,
      reorderPoint: 0,
      reorderQuantity: 0,
      location: '',
      ...input,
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
const csv = (...rows: string[]) => rows.join('\r\n');

describe('part import planning', () => {
  it('creates parts with defaults and opening balances in the stock ledger', () => {
    const file = csv(
      'SKU,Name,Unit,Unit Cost,Initial Quantity,Reorder Point,Reorder Quantity,Location',
      'B-6204,"Bearing 6204, sealed",,12.5,10,4,1E+01,"Stores, A1"',
      'G-1,Gasket,m,.75,,,,'
    );
    const preview = run(file);
    expect(preview).toMatchObject({
      kind: 'parts',
      summary: { rows: 2, create: 2, issues: 0 },
      rows: [
        { row: 2, key: 'B-6204', action: 'create', changes: [] },
        { row: 3, key: 'G-1', action: 'create', changes: [] },
      ],
    });
    expect(parts()).toEqual([]);
    run(file, { dryRun: false, planHash: preview.planHash! });
    expect(part('B-6204')).toMatchObject({
      name: 'Bearing 6204, sealed',
      unit: 'each',
      unitCost: 12.5,
      onHand: 10,
      reorderPoint: 4,
      reorderQuantity: 10,
      location: 'Stores, A1',
      version: 2,
    });
    expect(part('G-1')).toMatchObject({ unit: 'm', unitCost: 0.75, onHand: 0 });
    const ledger = listPartTransactions(
      fixture.db,
      fixture.alice.id,
      part('B-6204').id,
      10,
      0
    ).items;
    expect(ledger).toMatchObject([
      {
        kind: 'receive',
        quantity: 10,
        unitCost: 12.5,
        balanceAfter: 10,
        note: 'Opening balance',
      },
    ]);
    expect(events()).toEqual([
      ['part.created', { source: 'import' }],
      ['part.receive', { quantity: 10, balance: 10 }],
      ['part.created', { source: 'import' }],
      [
        'import.applied',
        { kind: 'parts', created: 2, updated: 0, unchanged: 0 },
      ],
    ]);
  });

  it('updates details by SKU without touching stock', () => {
    const bearing = add({ sku: 'B-6204', initialQuantity: 5, location: 'A1' });
    add({ sku: 'G-1', name: 'Gasket', unit: 'm' });
    const file = csv(
      'sku,name,unit_cost,initial_quantity,location,reorder_point',
      'b-6204,,14,99,,3',
      'G-1,Gasket,10,,,'
    );
    expect(run(file).rows).toEqual([
      {
        row: 2,
        key: 'b-6204',
        action: 'update',
        changes: ['unit_cost', 'reorder_point'],
      },
      { row: 3, key: 'G-1', action: 'unchanged', changes: [] },
    ]);
    run(file, { dryRun: false });
    expect(part('B-6204')).toMatchObject({
      id: bearing.id,
      sku: 'B-6204',
      name: 'Bearing',
      unitCost: 14,
      onHand: 5,
      reorderPoint: 3,
      location: 'A1',
    });
    expect(events().slice(-2)).toEqual([
      ['part.updated', { version: 3, revalued: true, source: 'import' }],
      [
        'import.applied',
        { kind: 'parts', created: 0, updated: 1, unchanged: 1 },
      ],
    ]);
  });

  it('folds only ASCII letters when matching SKUs, as the database does', () => {
    add({ sku: 'Ä-1' });
    const file = csv('sku,name', 'ä-1,Umlaut seal');
    expect(run(file).rows[0].action).toBe('create');
    run(file, { dryRun: false });
    expect(
      parts()
        .map((item) => item.sku)
        .sort()
    ).toEqual(['Ä-1', 'ä-1']);
  });

  it('reports every problem with its row and column', () => {
    add({ sku: 'OLD-1', reorderQuantity: 0 });
    const report = run(
      csv(
        'sku,name,unit_cost,reorder_quantity,initial_quantity,unit',
        ',Nameless,,,,',
        'P-1,"Pump, 1,5 kW","1,5",,,',
        'P-2,Pump,$3,,,',
        'P-3,Pump,-1,,,',
        'P-4,Pump,,0.0005,,',
        'P-5,,,,,',
        'p-6,Pump,,,abc,',
        'P-6,Pump,,,,',
        'S'.repeat(65) + ',Pump,,,,',
        'P-7,Pump,,,,' + 'u'.repeat(17),
        'OLD-1,,1e400,,,'
      )
    );
    expect(report.issues).toEqual([
      { row: 2, field: 'sku', message: 'Required.' },
      {
        row: 3,
        field: 'unit_cost',
        message:
          'Use a plain number such as 12.5, without thousands separators or currency symbols.',
      },
      {
        row: 4,
        field: 'unit_cost',
        message:
          'Use a plain number such as 12.5, without thousands separators or currency symbols.',
      },
      { row: 5, field: 'unit_cost', message: 'Use at least 0.' },
      {
        row: 6,
        field: 'reorder_quantity',
        message: 'Use 0 for no reorder quantity, or at least 0.001.',
      },
      { row: 7, field: 'name', message: 'Required for a new part.' },
      {
        row: 8,
        field: 'initial_quantity',
        message:
          'Use a plain number such as 12.5, without thousands separators or currency symbols.',
      },
      { row: 9, field: 'sku', message: 'Row 8 already lists "P-6".' },
      { row: 10, field: 'sku', message: 'Use at most 64 characters.' },
      { row: 11, field: 'unit', message: 'Use at most 16 characters.' },
      {
        row: 12,
        field: 'unit_cost',
        message:
          'Use a plain number such as 12.5, without thousands separators or currency symbols.',
      },
    ]);
    expect(report.summary).toMatchObject({ rows: 11, invalid: 11 });
    expect(
      run(csv('sku,name,unit_cost', 'P-1,Pump,2000000000')).issues
    ).toEqual([
      { row: 2, field: 'unit_cost', message: 'Use at most 1,000,000,000.' },
    ]);
  });

  it('refuses long numeric cells before matching them, in linear time', () => {
    const longest = '1.' + '0'.repeat(30);
    const report = run(
      csv(
        'sku,name,reorder_point',
        `P-1,Pump,${longest}`,
        `P-2,Pump,${longest}0`,
        `P-3,Pump,-${'9'.repeat(32)}`
      )
    );
    expect(report.issues).toEqual([
      {
        row: 3,
        field: 'reorder_point',
        message: 'Use a number of at most 32 characters.',
      },
      {
        row: 4,
        field: 'reorder_point',
        message: 'Use a number of at most 32 characters.',
      },
    ]);
    // A cell of digits that fails to match at its end used to take quadratic time
    // (100,000 digits blocked the server for ten seconds).
    const started = performance.now();
    const digits = run(
      csv('sku,name,unit_cost', `P-1,Pump,${'1'.repeat(100000)}x`)
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(digits.issues).toEqual([
      {
        row: 2,
        field: 'unit_cost',
        message: 'Use a number of at most 32 characters.',
      },
    ]);
  });
});

describe('part import limits and concurrency', () => {
  it('stops at the account part limit on the first row past it', () => {
    const stamp = new Date(fixture.now()).toISOString();
    transaction(fixture.db, () => {
      const insert = fixture.db.prepare(
        "INSERT INTO parts (id, user_id, sku, name, unit, unit_cost, on_hand, reorder_point, reorder_quantity, location, active, created_at, updated_at) VALUES (?, ?, ?, 'Filler', 'each', 0, 0, 0, 0, '', 1, ?, ?)"
      );
      for (let index = 0; index < PART_LIMIT - 1; index += 1)
        insert.run(randomUUID(), fixture.alice.id, 'F-' + index, stamp, stamp);
    });
    const report = run(csv('sku,name', 'F-1,Filler', 'N-1,New', 'N-2,New'));
    expect(report.issues).toEqual([
      {
        row: 4,
        field: null,
        message:
          'The file creates 2 parts, but the account has room for 1 more (the limit is 5,000).',
      },
    ]);
  });

  it('keeps opening balances within the stock ledger limit', () => {
    const bearing = add({ sku: 'B-1' });
    const stamp = new Date(fixture.now()).toISOString();
    // Generated inside SQLite with ascending IDs: 200,000 single inserts with random IDs
    // outlast the test timeout under coverage on a loaded machine.
    fixture.db
      .prepare(
        "WITH RECURSIVE filler(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM filler WHERE n < ?) INSERT INTO part_transactions (id, user_id, part_id, work_order_id, kind, quantity, unit_cost, balance_after, note, created_at) SELECT printf('filler-%06d', n), ?, ?, NULL, 'adjust', 1, 0, 1, 'Filler', ? FROM filler"
      )
      .run(PART_TRANSACTION_LIMIT - 1, fixture.alice.id, bearing.id, stamp);
    const report = run(
      csv('sku,name,initial_quantity', 'N-1,New,1', 'N-2,New,', 'N-3,New,2')
    );
    expect(report.issues).toEqual([
      {
        row: 4,
        field: 'initial_quantity',
        message:
          'The file records 2 opening balances, but the stock ledger has room for 1 more movements (the limit is 200,000).',
      },
    ]);
  });

  it('applies all or nothing and refuses a plan that changed since the dry run', () => {
    const bearing = add({ sku: 'B-1' });
    const file = csv('sku,name,reorder_point', 'B-1,,4', 'N-1,New,');
    const preview = run(file);
    // A receipt changes the part's version and cost, so the reviewed plan is stale.
    moveStock(
      fixture.db,
      fixture.alice.id,
      bearing.id,
      { kind: 'receive', quantity: 2, unitCost: 20, note: '' },
      fixture.now()
    );
    expect(
      rejected(() => run(file, { dryRun: false, planHash: preview.planHash! }))
    ).toMatchObject({ status: 409, code: 'PLAN_CHANGED' });
    expect(parts().map((item) => item.sku)).toEqual(['B-1']);
    patchPart(
      fixture.db,
      fixture.alice.id,
      bearing.id,
      { name: 'Bearing', version: 2 },
      fixture.now()
    );
    const invalid = rejected(() =>
      run(csv('sku,name', 'N-1,New', 'N-2,'), { dryRun: false })
    );
    expect(invalid).toMatchObject({
      status: 400,
      code: 'IMPORT_INVALID',
      message: 'The file has 1 issue, so nothing was imported.',
    });
    expect(parts().map((item) => item.sku)).toEqual(['B-1']);
    expect(run(file, { dryRun: false }).summary).toMatchObject({
      create: 1,
      update: 1,
    });
    expect(part('B-1')).toMatchObject({ reorderPoint: 4, onHand: 2 });
  });

  it('matches only the importing account’s parts', () => {
    add({ sku: 'B-1' });
    run(csv('sku,name', 'B-1,Bob bearing'), { dryRun: false }, fixture.bob.id);
    expect(parts(fixture.bob.id).map((item) => item.name)).toEqual([
      'Bob bearing',
    ]);
    expect(part('B-1').name).toBe('Bearing');
  });
});
