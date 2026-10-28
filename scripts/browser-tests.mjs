import { spawn } from 'node:child_process';
import { mkdtemp, lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
const directory = await mkdtemp(path.join(tmpdir(), 'factorymind-browser-'));
try {
  const child = spawn(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, FACTORYMIND_BROWSER_DIRECTORY: directory },
    }
  );
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  const target = path.resolve(directory);
  if (
    path.dirname(target) !== path.resolve(tmpdir()) ||
    !path.basename(target).startsWith('factorymind-browser-') ||
    (await lstat(target)).isSymbolicLink()
  )
    throw new Error('Unexpected browser test directory');
  // Playwright has stopped its server before exiting; Windows may need a moment to release file handles.
  await rm(target, { recursive: true, maxRetries: 10, retryDelay: 200 });
}
