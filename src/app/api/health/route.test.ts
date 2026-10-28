// @vitest-environment node
import { expect, it } from 'vitest';
import { GET } from './route';
it('returns uncached process liveness', async () => {
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'ok' });
});
