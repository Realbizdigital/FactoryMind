// @vitest-environment node
import { expect, it } from 'vitest';
import { validateRelease } from '../../scripts/release-policy.mjs';
it('accepts an exact stable release version', () => {
  expect(
    validateRelease({
      tag: 'v0.2.0',
      version: '0.2.0',
      lockVersion: '0.2.0',
      lockRootVersion: '0.2.0',
    })
  ).toBe('0.2.0');
});
it.each(['main', 'v01.2.0', 'v0.2.0-rc.1', 'v0.2.1', undefined])(
  'rejects invalid or mismatched release tag %s',
  (tag) => {
    expect(() =>
      validateRelease({
        tag,
        version: '0.2.0',
        lockVersion: '0.2.0',
        lockRootVersion: '0.2.0',
      })
    ).toThrow();
  }
);
it('rejects a lockfile that belongs to a different version', () => {
  expect(() =>
    validateRelease({
      tag: 'v0.2.0',
      version: '0.2.0',
      lockVersion: '0.1.0',
      lockRootVersion: '0.2.0',
    })
  ).toThrow();
});
