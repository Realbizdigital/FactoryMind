// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('describes a Node 22 development container matching the documented dev origin', () => {
  const config = JSON.parse(
    readFileSync('.devcontainer/devcontainer.json', 'utf8')
  );
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(config.image).toMatch(/typescript-node:.*22/);
  expect(config.forwardPorts).toEqual([9002]);
  expect(manifest.scripts.dev).toContain('-p 9002');
  expect(config.postCreateCommand).toMatch(/^npm ci && /);
  expect(config.postCreateCommand).toContain('npm run db:migrate');
  expect(manifest.engines.node).toBe('>=22.13.0');
});
it('runs every offline check from one script', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const steps = manifest.scripts['test:all'].split(' && ');
  for (const step of [
    'npm run lint',
    'npm run format:check',
    'npm run typecheck',
    'npm test',
    'npm run test:coverage-gate',
    'npm run build',
    'npm run test:artifact',
    'npm run test:smoke',
  ])
    expect(steps).toContain(step);
  expect(manifest.scripts['test:all']).not.toMatch(/e2e|playwright install/);
});
