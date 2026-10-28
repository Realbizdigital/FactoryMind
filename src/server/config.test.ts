// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { backendConfig } from './config';
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('APP_ORIGIN', 'http://localhost:9002');
  vi.stubEnv('FACTORYMIND_REGISTRATION_TOKEN', '');
  vi.stubEnv('SESSION_HOURS', '8');
  vi.stubEnv('AI_DAILY_LIMIT', '100');
});
afterEach(() => vi.unstubAllEnvs());
it('uses bounded defaults without enabling registration', () => {
  expect(backendConfig()).toMatchObject({
    origin: 'http://localhost:9002',
    secureCookies: false,
    registrationToken: '',
    dailyAiLimit: 100,
    sessionHours: 8,
  });
});
it.each([
  'https://example.test/path',
  'https://name:password@example.test',
  'ftp://example.test',
  'https://example.test?key=value',
])('rejects invalid origin %s', (origin) => {
  vi.stubEnv('APP_ORIGIN', origin);
  expect(() => backendConfig()).toThrow();
});
it('requires HTTPS for non-local production hosts and enables Secure cookies', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('APP_ORIGIN', 'http://example.test');
  expect(() => backendConfig()).toThrow('HTTPS');
  vi.stubEnv('APP_ORIGIN', 'https://example.test');
  expect(backendConfig().secureCookies).toBe(true);
});
it.each([
  ['AI_DAILY_LIMIT', '0'],
  ['SESSION_HOURS', '169'],
  ['AI_DAILY_LIMIT', 'not-a-number'],
  ['FACTORYMIND_REGISTRATION_TOKEN', 'short'],
])('rejects invalid %s', (key, value) => {
  vi.stubEnv(key, value);
  expect(() => backendConfig()).toThrow();
});
