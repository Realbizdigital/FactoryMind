// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory()
      ? sourceFiles(filename)
      : /\.(?:ts|tsx|mts|mjs)$/.test(filename) && !filename.includes('.test.')
        ? [filename]
        : [];
  });
}
it('documents every literal environment variable used by application and test runners', () => {
  const example = readFileSync('.env.example', 'utf8');
  const reference = readFileSync('docs/ENVIRONMENT.md', 'utf8');
  const names = new Set<string>();
  for (const filename of [
    ...sourceFiles('src'),
    ...sourceFiles('scripts'),
    'playwright.config.ts',
  ]) {
    for (const match of readFileSync(filename, 'utf8').matchAll(
      /\b(?:process\.)?env\.([A-Z][A-Z0-9_]*)/g
    ))
      names.add(match[1]);
  }
  names.add('SESSION_HOURS');
  names.add('FACTORYMIND_REGISTRATION_TOKEN');
  names.add('FACTORYMIND_REGISTRATION_TOKEN_FILE');
  for (const name of names) {
    expect(
      example,
      `Document ${name}, including runner-managed variables as comments`
    ).toContain(name);
    expect(reference, `Describe ${name} in docs/ENVIRONMENT.md`).toContain(
      `| ${name} `
    );
  }
  expect(example).not.toMatch(/^NODE_ENV=development$/m);
  expect(example).not.toMatch(
    /^FACTORYMIND_(?:BROWSER_DIRECTORY|SMOKE_INVITATION)=.+$/m
  );
});
