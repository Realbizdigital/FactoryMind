// @vitest-environment node
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { assertStandalone } from '../../scripts/check-artifact.mjs';
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'factorymind-artifact-'));
  writeFileSync(path.join(directory, 'server.js'), '// fixture');
  writeFileSync(path.join(directory, 'database-cli.mjs'), '// fixture');
});
afterEach(() => {
  for (const name of readdirSync(directory)) {
    if (name === 'data') rmdirSync(path.join(directory, name));
    else unlinkSync(path.join(directory, name));
  }
  rmdirSync(directory);
});
it('accepts a minimal clean standalone artifact', () => {
  expect(() => assertStandalone(directory)).not.toThrow();
});
it('rejects copied private runtime directories', () => {
  mkdirSync(path.join(directory, 'data'));
  expect(() => assertStandalone(directory)).toThrow(
    'private runtime directories'
  );
});
it.each(['.env.local', 'private.sqlite', 'private.sqlite-wal'])(
  'rejects sensitive artifact file %s',
  (name) => {
    writeFileSync(path.join(directory, name), 'fixture');
    expect(() => assertStandalone(directory)).toThrow(
      'Private environment/database'
    );
  }
);
