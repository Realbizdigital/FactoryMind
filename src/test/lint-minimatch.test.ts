// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

/**
 * package.json overrides minimatch to 11.x because GHSA-g3hv-75wg-m249 has no fix for
 * 3.x. minimatch 3 exported the matcher function itself; 11 exports an object. ESLint and
 * typescript-eslint use the named exports and work, but some rules in eslint-plugin-import,
 * eslint-plugin-jsx-a11y and eslint-plugin-react call the old function export and would
 * throw. This test fails if the lint configuration ever enables one of those rules.
 */
const require = createRequire(import.meta.url);
const legacyCall = /require\(\s*['"]minimatch['"]\s*\)/;

function pluginRoot(name: string) {
  return path.dirname(require.resolve(name + '/package.json'));
}
function legacyMinimatchRules(plugin: string, prefix: string) {
  const root = path.join(pluginRoot(plugin), 'lib');
  const helpers = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.js') && !file.startsWith('rules'))
    .filter((file) =>
      legacyCall.test(readFileSync(path.join(root, file), 'utf8'))
    )
    .map((file) => path.basename(file, '.js'));
  return readdirSync(path.join(root, 'rules'))
    .filter((file) => file.endsWith('.js'))
    .filter((file) => {
      const source = readFileSync(path.join(root, 'rules', file), 'utf8');
      return (
        legacyCall.test(source) ||
        helpers.some((helper) => source.includes('/' + helper))
      );
    })
    .map((file) => prefix + file.replace(/\.js$/, ''));
}

it('keeps the patched minimatch override in place', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(manifest.overrides.minimatch).toMatch(/^\^?11\./);
  const installed = JSON.parse(
    readFileSync(
      path.join(
        path.dirname(require.resolve('minimatch')),
        '..',
        '..',
        'package.json'
      ),
      'utf8'
    )
  );
  expect(Number(installed.version.split('.')[0])).toBeGreaterThanOrEqual(11);
});

it('enables no lint rule that calls minimatch through its old function export', async () => {
  const affected = [
    ...legacyMinimatchRules('eslint-plugin-import', 'import/'),
    ...legacyMinimatchRules('eslint-plugin-jsx-a11y', 'jsx-a11y/'),
    ...legacyMinimatchRules('eslint-plugin-react', 'react/'),
  ];
  // The scan must find the known offenders, or it has stopped detecting anything.
  expect(affected).toEqual(
    expect.arrayContaining([
      'import/order',
      'jsx-a11y/label-has-associated-control',
      'react/jsx-pascal-case',
    ])
  );
  const eslint = new ESLint();
  for (const file of [
    'src/app/page.tsx',
    'src/server/api.ts',
    'scripts/smoke.mjs',
  ]) {
    const config = await eslint.calculateConfigForFile(file);
    const enabled = Object.entries(config.rules ?? {})
      .filter(([, setting]) => {
        const level = Array.isArray(setting) ? setting[0] : setting;
        return level !== 0 && level !== 'off';
      })
      .map(([name]) => name);
    expect(
      enabled.filter((name) => affected.includes(name)),
      `${file}: these rules need minimatch 3; see src/test/lint-minimatch.test.ts`
    ).toEqual([]);
  }
}, 30000);
