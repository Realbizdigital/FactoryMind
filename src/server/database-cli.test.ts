// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrations, openDatabase } from './database';
import { audit } from './audit';
const exec = promisify(execFile);
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'factorymind-cli-'));
});
afterEach(() => {
  if (
    path.dirname(path.resolve(directory)) !== path.resolve(tmpdir()) ||
    !path.basename(directory).startsWith('factorymind-cli-') ||
    lstatSync(directory).isSymbolicLink()
  )
    throw new Error('Unexpected test directory');
  rmSync(directory, { recursive: true });
});
function command(...args: string[]) {
  return exec(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'scripts/database.ts', ...args],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        FACTORYMIND_DB_PATH: path.join(directory, 'test.sqlite'),
      },
      windowsHide: true,
    }
  );
}
it('migrates a fresh file and verifies database and referential integrity', async () => {
  expect(JSON.parse((await command('migrate')).stdout)).toMatchObject({
    schemaVersion: migrations.at(-1)!.version,
    status: 'ready',
  });
  const checks = JSON.parse((await command('integrity')).stdout);
  expect(checks.integrity).toEqual([{ integrity_check: 'ok' }]);
  expect(checks.foreignKeys).toEqual([]);
}, 20000);
it('fails integrity verification on orphaned account references', async () => {
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  db.exec(
    "PRAGMA foreign_keys = OFF; INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms) VALUES ('fixture-hash', 'missing-user', 0, 1);"
  );
  db.close();
  await expect(command('integrity')).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining('sessions'),
  });
}, 20000);
it('refuses unsupported commands and invalid retention windows', async () => {
  await expect(command('unknown')).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining('Supported commands'),
  });
  await expect(command('prune', '0')).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining('Retention days'),
  });
}, 20000);
it('lets an operator reset two-factor authentication for a locked-out account', async () => {
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, created_at, totp_secret, totp_enabled_at) VALUES ('u1', 'locked@example.test', 'Locked', 'hash', '2026-01-01', 'JBSWY3DPEHPK3PXP', '2026-01-01')"
  ).run();
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_ms, expires_ms, id) VALUES ('h1', 'u1', 0, 9999999999999, 's1')"
  ).run();
  db.close();
  expect(
    JSON.parse((await command('reset-mfa', 'LOCKED@example.test')).stdout)
  ).toEqual({ status: 'reset', wasEnabled: true, signedOut: 1 });
  const check = openDatabase(path.join(directory, 'test.sqlite'));
  expect(
    check.prepare('SELECT totp_secret, totp_enabled_at FROM users').get()
  ).toEqual({ totp_secret: null, totp_enabled_at: null });
  expect(
    check
      .prepare(
        "SELECT event FROM audit_events WHERE event = 'mfa.reset_by_operator'"
      )
      .all()
  ).toHaveLength(1);
  check.close();
  await expect(command('reset-mfa', 'nobody@example.test')).rejects.toThrow(
    /No account uses that email address/
  );
  await expect(command('reset-mfa')).rejects.toThrow(
    /Provide the account email/
  );
}, 30000);
it('verifies every account audit chain and fails on tampering', async () => {
  const db = openDatabase(path.join(directory, 'test.sqlite'));
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'chain@example.test', 'Chain', 'hash', '2026-01-01')"
  ).run();
  for (let index = 0; index < 3; index += 1)
    audit(db, 'u1', 'asset.created', null, { index }, Date.parse('2026-01-02'));
  db.close();
  const clean = (await command('verify-audit')).stdout.trim().split('\n');
  expect(JSON.parse(clean[0])).toMatchObject({
    account: 'chain@example.test',
    verified: true,
    checked: 3,
  });
  expect(JSON.parse(clean.at(-1)!)).toEqual({ accounts: 1, broken: 0 });
  const tamper = openDatabase(path.join(directory, 'test.sqlite'));
  tamper
    .prepare("UPDATE audit_events SET event = 'asset.deleted' WHERE seq = 2")
    .run();
  tamper.close();
  const failed = await command('verify-audit').catch((error) => error);
  expect(failed.code).toBe(1);
  expect(JSON.parse(failed.stdout.trim().split('\n')[0])).toMatchObject({
    verified: false,
    problem: { seq: 2, reason: 'altered' },
  });
}, 30000);
