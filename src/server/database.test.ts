// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  openDatabase,
  migrateDatabase,
  migrations,
  pruneDatabase,
  transaction,
} from './database';
import { consumeLimits } from './rate-limit';
import { idSchema } from './contracts';
import { backendFixture } from '@/test/backend-fixtures';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
it('applies migrations idempotently and rejects checksum drift', () => {
  migrateDatabase(fixture.db);
  expect(
    fixture.db.prepare('SELECT count(*) AS count FROM schema_migrations').get()!
      .count
  ).toBe(migrations.length);
  fixture.db
    .prepare('UPDATE schema_migrations SET checksum = ? WHERE version = 1')
    .run('tampered');
  expect(() => migrateDatabase(fixture.db)).toThrow('checksum mismatch');
});
it('rolls back failed transactions', () => {
  expect(() =>
    transaction(fixture.db, () => {
      fixture.db
        .prepare('INSERT INTO rate_counters VALUES (?, ?, ?, ?, ?)')
        .run('scope', 'subject', 1, 1, 2);
      throw new Error('rollback');
    })
  ).toThrow();
  expect(fixture.db.prepare('SELECT * FROM rate_counters').all()).toHaveLength(
    0
  );
});
it('enforces persistent request limits with atomic rollback', () => {
  const limits = [
    { scope: 'test-minute', maximum: 2, windowMs: 60000 },
    { scope: 'test-day', maximum: 3, windowMs: 86400000 },
  ];
  consumeLimits(fixture.db, fixture.alice.id, limits, fixture.now());
  consumeLimits(fixture.db, fixture.alice.id, limits, fixture.now());
  expect(() =>
    consumeLimits(fixture.db, fixture.alice.id, limits, fixture.now())
  ).toThrow('budget exhausted');
  fixture.advance(60000);
  consumeLimits(fixture.db, fixture.alice.id, limits, fixture.now());
  expect(() =>
    consumeLimits(fixture.db, fixture.alice.id, limits, fixture.now())
  ).toThrow();
  expect(
    fixture.db
      .prepare(
        "SELECT count FROM rate_counters WHERE scope = 'test-minute' AND subject = ? AND bucket = ?"
      )
      .get(fixture.alice.id, Math.floor(fixture.now() / 60000))!.count
  ).toBe(1);
});
it('persists data and quota counters across database reopen and produces a consistent backup', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'factorymind-db-test-'));
  const filename = path.join(directory, 'source.sqlite');
  const backup = path.join(directory, 'backup.sqlite');
  let db = openDatabase(filename);
  db.prepare('INSERT INTO rate_counters VALUES (?, ?, ?, ?, ?)').run(
    'test',
    'subject',
    1,
    3,
    9999999999999
  );
  db.prepare('VACUUM INTO ?').run(backup);
  db.close();
  db = openDatabase(filename);
  expect(db.prepare('SELECT count FROM rate_counters').get()!.count).toBe(3);
  db.close();
  const snapshot = openDatabase(backup);
  expect(
    snapshot.prepare('PRAGMA integrity_check').get()!.integrity_check
  ).toBe('ok');
  expect(snapshot.prepare('SELECT count FROM rate_counters').get()!.count).toBe(
    3
  );
  snapshot.close();
  // Remove only the known files in the temporary directory created by this test.
  for (const name of readdirSync(directory)) {
    if (!/^(source|backup)\.sqlite(?:-wal|-shm)?$/.test(name))
      throw new Error('Unexpected temporary file');
    unlinkSync(path.join(directory, name));
  }
  rmdirSync(directory);
});
it('prunes expired sessions and counters without deleting reports or assets', async () => {
  await fixture.request('/assets', {
    method: 'POST',
    body: { name: 'Motor', equipmentType: 'Motor' },
  });
  consumeLimits(
    fixture.db,
    fixture.alice.id,
    [{ scope: 'test', maximum: 10, windowMs: 60000 }],
    fixture.now()
  );
  const result = pruneDatabase(fixture.db, fixture.now() + 100 * 86400000, 90);
  expect(result.sessions).toBe(2);
  expect(result.counters).toBeGreaterThan(0);
  expect(
    fixture.db.prepare('SELECT count(*) AS count FROM assets').get()!.count
  ).toBe(1);
});

it('refuses to run an older application against a newer database version', () => {
  fixture.db
    .prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
    .run(999, 'future', new Date().toISOString());
  expect(() => migrateDatabase(fixture.db)).toThrow(
    'newer than this application'
  );
});

it('upgrades a version-one database while preserving accounts and sessions', () => {
  fixture.db.exec(
    'DROP TABLE telemetry_batches; DROP TABLE api_tokens; DELETE FROM schema_migrations WHERE version = 2;'
  );
  migrateDatabase(fixture.db);
  expect(
    fixture.db.prepare('SELECT count(*) AS total FROM users').get()!.total
  ).toBe(2);
  expect(
    fixture.db.prepare('SELECT count(*) AS total FROM sessions').get()!.total
  ).toBe(2);
  expect(
    fixture.db.prepare('SELECT count(*) AS total FROM api_tokens').get()!.total
  ).toBe(0);
  expect(fixture.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('upgrades a version-two database with records to the alert schema', async () => {
  const asset = (
    await (
      await fixture.request('/assets', {
        method: 'POST',
        body: { name: 'Motor', equipmentType: 'Motor' },
      })
    ).json()
  ).data;
  fixture.db.exec(
    'DROP TABLE alerts; DROP TABLE alert_rules; DELETE FROM schema_migrations WHERE version = 3;'
  );
  migrateDatabase(fixture.db);
  expect(
    fixture.db
      .prepare('SELECT max(version) AS version FROM schema_migrations')
      .get()!.version
  ).toBe(migrations.at(-1)!.version);
  const rule = await fixture.request('/alert-rules', {
    method: 'POST',
    body: {
      assetId: asset.id,
      name: 'Upgraded',
      metric: 'temperature',
      operator: 'gt',
      threshold: 1,
    },
  });
  expect(rule.status).toBe(201);
  expect((await (await fixture.request('/assets')).json()).data.total).toBe(1);
  expect(fixture.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('upgrades version-three work orders without inventing lifecycle data', async () => {
  const created = await fixture.request('/work-orders', {
    method: 'POST',
    body: { title: 'Legacy order' },
  });
  const order = (await created.json()).data;
  fixture.db.exec(
    'DROP INDEX work_orders_completed; DROP INDEX work_orders_asset_created; ALTER TABLE work_orders DROP COLUMN completed_at; ALTER TABLE work_orders DROP COLUMN started_at; ALTER TABLE work_orders DROP COLUMN maintenance_type; DELETE FROM schema_migrations WHERE version = 4;'
  );
  migrateDatabase(fixture.db);
  const upgraded = (
    await (await fixture.request('/work-orders/' + order.id)).json()
  ).data;
  expect(upgraded).toMatchObject({
    title: 'Legacy order',
    maintenanceType: null,
    startedAt: null,
    completedAt: null,
    version: 1,
  });
  expect(fixture.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('upgrades a populated database from every earlier schema version', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createHash } = await import('node:crypto');
  const { getOrder } = await import('./operations');
  for (let applied = 1; applied < migrations.length; applied += 1) {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT'
    );
    for (const migration of migrations.slice(0, applied)) {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(
        migration.version,
        createHash('sha256').update(migration.sql).digest('hex'),
        '2026-01-01T00:00:00.000Z'
      );
    }
    const stamp = '2026-01-01T00:00:00.000Z';
    db.exec(
      `INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'legacy@example.test', 'Legacy', 'hash', '${stamp}');
       INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES ('a1', 'u1', 'Mixer', 'Mixer', '', 'active', 1, '${stamp}', '${stamp}');
       INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, version, created_at, updated_at) VALUES ('w1', 'u1', 'a1', 'Legacy', '', 'high', 'open', NULL, 1, '${stamp}', '${stamp}');
       INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms) VALUES ('legacy-1', 'u1', 0, 1), ('legacy-2', 'u1', 0, 1), ('legacy-3', 'u1', 0, 1);`
    );
    migrateDatabase(db);
    expect(
      db.prepare('SELECT max(version) AS version FROM schema_migrations').get()!
        .version,
      `from version ${applied}`
    ).toBe(migrations.at(-1)!.version);
    expect(getOrder(db, 'u1', 'w1')).toMatchObject({
      title: 'Legacy',
      assetId: 'a1',
      priority: 'high',
    });
    // Sessions from before migration 12 get distinct UUIDs the API can revoke.
    if (applied < 12) {
      const ids = db
        .prepare('SELECT id FROM sessions ORDER BY token_hash')
        .all()
        .map((row) => String(row.id));
      expect(new Set(ids).size, `from version ${applied}`).toBe(3);
      for (const id of ids)
        expect(idSchema.safeParse(id).success, id).toBe(true);
    }
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({
      integrity_check: 'ok',
    });
    db.close();
  }
});

it('enforces production run invariants in the schema itself', async () => {
  const asset = (
    await (
      await fixture.request('/assets', {
        method: 'POST',
        body: { name: 'Line', equipmentType: 'Line' },
      })
    ).json()
  ).data;
  const insert = (
    planned: number,
    downtime: number,
    total: number,
    good: number,
    end = '2026-10-27T10:00:00.000Z'
  ) =>
    fixture.db
      .prepare(
        "INSERT INTO production_runs VALUES (?, ?, ?, '2026-10-27T08:00:00.000Z', ?, ?, ?, 1, ?, ?, '[]', '', 1, 'x', 'x')"
      )
      .run(
        crypto.randomUUID(),
        fixture.alice.id,
        asset.id,
        end,
        planned,
        downtime,
        total,
        good
      );
  expect(() => insert(60, 0, 10, 10)).not.toThrow();
  expect(() => insert(0, 0, 0, 0)).toThrow(/CHECK/);
  expect(() => insert(60, 61, 0, 0)).toThrow(/CHECK/);
  expect(() => insert(60, 0, 1, 2)).toThrow(/CHECK/);
  expect(() => insert(60, 0, 0, 0, '2026-10-27T07:00:00.000Z')).toThrow(
    /CHECK/
  );
});

it('enforces inventory invariants in the schema itself', () => {
  const stamp = '2026-10-27T08:00:00.000Z';
  const part = (sku: string, onHand = 0) =>
    fixture.db
      .prepare(
        "INSERT INTO parts VALUES (?, ?, ?, 'Part', 'each', 1, ?, 0, 0, '', 1, 1, ?, ?)"
      )
      .run(crypto.randomUUID(), fixture.alice.id, sku, onHand, stamp, stamp);
  expect(() => part('A-1')).not.toThrow();
  expect(() => part('a-1')).toThrow(/UNIQUE/);
  expect(() => part('B-1', -1)).toThrow(/CHECK/);
  const id = String(
    fixture.db.prepare("SELECT id FROM parts WHERE sku = 'A-1'").get()!.id
  );
  const movement = (quantity: number, balance: number, kind = 'receive') =>
    fixture.db
      .prepare(
        "INSERT INTO part_transactions VALUES (?, ?, ?, NULL, ?, ?, 1, ?, '', ?)"
      )
      .run(
        crypto.randomUUID(),
        fixture.alice.id,
        id,
        kind,
        quantity,
        balance,
        stamp
      );
  expect(() => movement(1, 1)).not.toThrow();
  expect(() => movement(0, 1)).toThrow(/CHECK/);
  expect(() => movement(-2, -1)).toThrow(/CHECK/);
  expect(() => movement(1, 1, 'gift')).toThrow(/CHECK/);
});
