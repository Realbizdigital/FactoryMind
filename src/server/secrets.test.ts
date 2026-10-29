// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  mkdtempSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { secretValue } from './secrets';
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'factorymind-secrets-'));
});
afterEach(() => {
  for (const name of readdirSync(directory)) {
    if (name !== 'secret') throw new Error('Unexpected fixture');
    unlinkSync(path.join(directory, name));
  }
  rmdirSync(directory);
});
const fixture = (value: string | Buffer) => {
  const filename = path.join(directory, 'secret');
  writeFileSync(filename, value);
  return filename;
};
it('supports disabled secrets and explicitly injected environment values', () => {
  expect(secretValue('INVITATION', {})).toBe('');
  expect(secretValue('INVITATION', { INVITATION: 'test-only-value' })).toBe(
    'test-only-value'
  );
});
it('loads mounted secret files and accepts a single final newline', () => {
  expect(
    secretValue('INVITATION', {
      INVITATION_FILE: fixture('test-only-value\r\n'),
    })
  ).toBe('test-only-value');
});
it('rejects ambiguous sources instead of silently choosing a credential', () => {
  expect(() =>
    secretValue('INVITATION', {
      INVITATION: 'test-only-value',
      INVITATION_FILE: 'private-filename',
    })
  ).toThrow('not both');
});
it.each([
  '',
  'x'.repeat(4097),
  'line-one\nline-two',
  Buffer.from([0xff, 0xfe]),
])(
  'rejects malformed or oversized file content without disclosure',
  (value) => {
    const filename = fixture(value);
    try {
      secretValue('INVITATION', { INVITATION_FILE: filename });
      throw new Error('Accepted invalid secret');
    } catch (error) {
      expect(String(error)).toContain('Cannot load INVITATION_FILE');
      expect(String(error)).not.toContain(filename);
    }
  }
);
it('rejects directories and unreadable files with a safe configuration error', () => {
  expect(() =>
    secretValue('INVITATION', { INVITATION_FILE: directory })
  ).toThrow('Cannot load');
  expect(() =>
    secretValue('INVITATION', {
      INVITATION_FILE: path.join(directory, 'absent'),
    })
  ).toThrow('Cannot load');
});
it.each(['x'.repeat(257), 'line\nbreak', 'nul\0value'])(
  'rejects malformed direct secret values',
  (value) => {
    expect(() => secretValue('INVITATION', { INVITATION: value })).toThrow(
      'Invalid INVITATION'
    );
  }
);

it('observes invitation rotation when the mounted file is replaced', () => {
  const filename = fixture('test-only-first-invitation');
  expect(secretValue('INVITATION', { INVITATION_FILE: filename })).toBe(
    'test-only-first-invitation'
  );
  writeFileSync(filename, 'test-only-replacement-invitation');
  expect(secretValue('INVITATION', { INVITATION_FILE: filename })).toBe(
    'test-only-replacement-invitation'
  );
});
