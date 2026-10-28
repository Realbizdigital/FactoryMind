// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
vi.mock('@/server/database', async (original) => ({
  ...(await original<typeof import('@/server/database')>()),
  getDatabase: vi.fn(),
}));
vi.mock('@/server/config', async (original) => ({
  ...(await original<typeof import('@/server/config')>()),
  backendConfig: vi.fn(),
}));
import { getDatabase } from '@/server/database';
import { backendConfig } from '@/server/config';
import { GET } from './route';
afterEach(() => vi.restoreAllMocks());
it('dispatches requests through the configured database and protects private resources', async () => {
  const fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.mocked(getDatabase).mockReturnValue(fixture.db);
  vi.mocked(backendConfig).mockReturnValue(fixture.config);
  try {
    const response = await GET(
      new Request(fixture.config.origin + '/api/v1/assets')
    );
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
  } finally {
    fixture.db.close();
  }
});
it('maps startup failures to a generic correlated 503', async () => {
  vi.mocked(getDatabase).mockImplementation(() => {
    throw new Error('Private disk path');
  });
  const response = await GET(new Request('http://localhost/api/v1/assets'));
  expect(response.status).toBe(503);
  expect(response.headers.get('X-Request-ID')).toMatch(/^[a-f0-9-]{36}$/);
  const body = await response.text();
  expect(body).toContain('BACKEND_UNAVAILABLE');
  expect(body).not.toContain('Private disk path');
});
