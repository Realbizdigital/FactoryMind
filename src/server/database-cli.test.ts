// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrations, openDatabase } from './database';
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
