// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';
beforeEach(() => {
  for (const key of [
    'GEMINI_API_KEY',
    'GOOGLE_GENAI_API_KEY',
    'GOOGLE_API_KEY',
  ])
    vi.stubEnv(key, '');
});
afterEach(() => vi.unstubAllEnvs());
it('reports liveness without requiring paid provider access', async () => {
  vi.stubEnv('GOOGLE_GENAI_API_KEY', '');
  vi.stubEnv('GOOGLE_API_KEY', '');
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'ok', aiConfigured: false });
});
it.each(['GEMINI_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_API_KEY'])(
  'reports %s presence without exposing key material',
  async (key) => {
    vi.stubEnv(key, 'private-test-key');
    expect(await GET().json()).toEqual({ status: 'ok', aiConfigured: true });
  }
);
