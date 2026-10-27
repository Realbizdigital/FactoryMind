// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from './route';
afterEach(() => vi.unstubAllEnvs());
it('reports liveness without requiring paid provider access', async () => {
  vi.stubEnv('GOOGLE_GENAI_API_KEY', '');
  vi.stubEnv('GOOGLE_API_KEY', '');
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'ok', aiConfigured: false });
});
it('reports configuration presence without exposing key material', async () => {
  vi.stubEnv('GOOGLE_GENAI_API_KEY', 'private-test-key');
  expect(await GET().json()).toEqual({ status: 'ok', aiConfigured: true });
});
