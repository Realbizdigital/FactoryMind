// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  COMMIT_TYPES,
  commitMessageProblems,
  SUBJECT_LIMIT,
} from '../../scripts/check-commit-message.mjs';

describe('commit message convention', () => {
  it.each([
    'feat: add meter plans',
    'fix(webhooks): retry deliveries after a timeout',
    'refactor(work-orders)!: rename the assignee field',
    'feat!: drop the v0 API',
    'docs(env): explain NODE_ENV\n\nThe runtime sets it, so the example only comments it.',
    'ci: run checks on pull requests\n\nBody line one.\nBody line two.\n',
    'chore(deps.dev): bump vitest',
  ])('accepts %j', (message) => {
    expect(commitMessageProblems(message)).toEqual([]);
  });

  it('accepts every documented type', () => {
    for (const type of COMMIT_TYPES)
      expect(commitMessageProblems(`${type}: change something`)).toEqual([]);
  });

  it.each([
    'Merge pull request #22 from Realbizdigital/release/0.9\n\nRelease 0.9.0',
    "Merge branch 'main' into refactor/module-structure",
    'Revert "feat: add meter plans"\n\nThis reverts commit 0123abc.',
  ])('accepts the subjects Git writes itself: %j', (message) => {
    expect(commitMessageProblems(message)).toEqual([]);
  });

  it('ignores comment lines and everything below the scissors line', () => {
    expect(
      commitMessageProblems(
        [
          '# Please enter the commit message for your changes.',
          'fix: keep the scissors',
          '',
          '# ------------------------ >8 ------------------------',
          'diff --git a/file b/file',
        ].join('\n')
      )
    ).toEqual([]);
  });

  it.each([
    ['Add meter plans', /type\(scope\): description/],
    ['feature: add meter plans', /Use one of these types/],
    ['Fix: add meter plans', /type\(scope\): description/],
    ['fix(Webhooks): retry', /lower case/],
    ['fix(): retry', /lower case/],
    ['fix:retry without a space', /type\(scope\): description/],
    ['fix: ', /Describe the change/],
    ['fix:', /Describe the change/],
    ['', /empty/],
    ['# only a comment', /empty/],
  ])('refuses %j', (message, problem) => {
    expect(commitMessageProblems(message).join('\n')).toMatch(problem);
  });

  it('limits the subject, not the body', () => {
    const subject = 'fix: ' + 'x'.repeat(SUBJECT_LIMIT - 5);
    expect(commitMessageProblems(subject)).toEqual([]);
    expect(commitMessageProblems(subject + 'x').join()).toMatch(
      `${SUBJECT_LIMIT + 1} characters`
    );
    expect(commitMessageProblems(subject + '\n\n' + 'y'.repeat(200))).toEqual(
      []
    );
    expect(commitMessageProblems('Merge ' + 'z'.repeat(80)).join()).toMatch(
      /characters/
    );
  });

  it('needs a blank line between the subject and the body', () => {
    expect(commitMessageProblems('fix: retry\nBecause it failed.')).toEqual([
      'Leave a blank line between the subject and the body.',
    ]);
  });
});

describe('check-commit-message command', () => {
  let directory: string;
  const script = path.resolve('scripts/check-commit-message.mjs');
  const run = (args: string[], cwd = process.cwd()) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'factorymind-commits-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('checks the message file a commit-msg hook receives', () => {
    const file = path.join(directory, 'COMMIT_EDITMSG');
    writeFileSync(file, 'test(git): cover the hook\n');
    expect(run([file]).status).toBe(0);
    writeFileSync(file, 'Cover the hook\n');
    const refused = run([file]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('Cover the hook');
    expect(refused.stderr).toContain('CONTRIBUTING.md');
  });

  it('checks every commit in a range and names the ones that break it', () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.test');
    git('config', 'user.name', 'Fixture');
    git('config', 'commit.gpgsign', 'false');
    const commit = (message: string) =>
      git('commit', '-q', '--no-verify', '--allow-empty', '-m', message);
    commit('chore: start');
    const base = git('rev-parse', 'HEAD');
    commit('feat(api): add a route');
    expect(run(['--range', `${base}..HEAD`], directory).status).toBe(0);
    commit('Add another route');
    const bad = git('rev-parse', 'HEAD');
    const refused = run(['--range', `${base}..HEAD`], directory);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${bad}: Add another route`);
    expect(refused.stderr).not.toContain('feat(api)');
  });

  it('explains how to call it', () => {
    expect(run([]).status).toBe(2);
    expect(run(['--range']).stderr).toContain('Usage');
  });
});

describe('commit-msg hook', () => {
  it('runs the checker on the message file and is installed by prepare', () => {
    const hook = readFileSync('.githooks/commit-msg', 'utf8');
    expect(hook).toMatch(/^#!\/bin\/sh\n/);
    expect(hook).toContain('node scripts/check-commit-message.mjs "$1"');
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(manifest.scripts.prepare).toContain('core.hooksPath');
    expect(manifest.scripts.prepare).toContain('.githooks');
  });

  const prepare = (cwd: string) => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
    const code = JSON.parse(manifest.scripts.prepare.replace(/^node -e /, ''));
    return spawnSync(process.execPath, ['-e', code], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  };

  it('points Git at the hooks only inside a checkout', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'factorymind-prepare-'));
    const hooksPath = () =>
      spawnSync('git', ['config', '--local', 'core.hooksPath'], {
        cwd: directory,
        encoding: 'utf8',
      }).stdout.trim();
    try {
      // A Docker build context or an unpacked archive has no .git: nothing to do.
      const outside = prepare(directory);
      expect(outside.status).toBe(0);
      expect(outside.stderr).toBe('');
      execFileSync('git', ['init', '-q'], { cwd: directory });
      expect(hooksPath()).toBe('');
      expect(prepare(directory).status).toBe(0);
      expect(hooksPath()).toBe('.githooks');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
