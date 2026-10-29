import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const directory = mkdtempSync(path.join(tmpdir(), 'factorymind-gate-'));
try {
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      'src/lib/api-client.test.ts',
      '--coverage',
      '--coverage.reporter=text',
      '--coverage.reportsDirectory=' + path.join(directory, 'coverage'),
      '--coverage.thresholds.lines=100',
      '--coverage.thresholds.statements=100',
      '--coverage.thresholds.functions=100',
      '--coverage.thresholds.branches=100',
    ],
    { encoding: 'utf8', timeout: 60000, windowsHide: true }
  );
  const output = String(result.stdout || '') + String(result.stderr || '');
  assert.equal(
    result.error,
    undefined,
    'Coverage probe must start and complete normally.'
  );
  assert.equal(result.signal, null, 'Coverage probe must not be terminated.');
  assert.equal(
    result.status,
    1,
    'Intentionally incomplete coverage must fail.'
  );
  assert.match(
    output,
    /Coverage for (lines|statements|functions|branches).*does not meet/s,
    'The failure must be caused by coverage, not a broken test or configuration.'
  );
  console.log(
    'Coverage gate verified: an intentionally under-covered run was rejected.'
  );
} finally {
  const target = path.resolve(directory);
  assert.equal(path.dirname(target), path.resolve(tmpdir()));
  assert.ok(path.basename(target).startsWith('factorymind-gate-'));
  assert.equal(lstatSync(target).isSymbolicLink(), false);
  rmSync(target, { recursive: true });
}
