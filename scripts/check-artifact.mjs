import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export function assertStandalone(root) {
  assert.ok(
    existsSync(path.join(root, 'server.js')),
    'Build the standalone server before verifying the artifact.'
  );
  assert.ok(
    existsSync(path.join(root, 'database-cli.mjs')),
    'The production image must include its database maintenance CLI.'
  );
  const privateRoots = new Set([
    'src',
    'scripts',
    'e2e',
    'playwright-report',
    'test-results',
    'security-reports',
    'data',
    'backups',
    '.secrets',
    '.git',
  ]);
  for (const entry of readdirSync(root))
    assert.ok(
      !privateRoots.has(entry),
      'Source, test or private runtime directories must not be included in the standalone artifact.'
    );
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      assert.ok(
        !/^\.env(?:\.|$)/.test(entry.name) &&
          !/\.sqlite(?:3)?(?:-wal|-shm)?$/.test(entry.name),
        'Private environment/database files must not be included in the standalone artifact.'
      );
      if (entry.isDirectory()) walk(path.join(directory, entry.name));
    }
  };
  walk(root);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  assertStandalone(path.resolve('.next/standalone'));
  console.log(
    'Standalone artifact verified: private runtime inputs, source and test artifacts are excluded.'
  );
}
