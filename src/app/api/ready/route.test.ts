// @vitest-environment node
import { expect, it, vi } from 'vitest';
vi.mock('@/server/database', () => ({
  getDatabase: vi.fn(),
  migrations: [{ version: 1 }],
}));
import { getDatabase } from '@/server/database';
import { GET } from './route';
it('reports database readiness without exposing its filename', async () => {
  vi.mocked(getDatabase).mockReturnValue({
    prepare: () => ({ get: () => ({ value: 1 }) }),
  } as never);
  const response = GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ready', schemaVersion: 1 });
  expect(response.headers.get('Cache-Control')).toBe('no-store');
});
it('returns a generic 503 on database failure', async () => {
  vi.mocked(getDatabase).mockImplementation(() => {
    throw new Error('private database filename');
  });
  const response = GET();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private database');
});
