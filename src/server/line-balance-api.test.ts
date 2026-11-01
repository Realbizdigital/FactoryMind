// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { defaultLine } from '@/lib/line-balance';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
it('analyzes a line for a session and for planning tokens only', async () => {
  const response = await fixture.request('/planning/line', {
    method: 'POST',
    body: defaultLine,
  });
  expect(response.status).toBe(200);
  const data = (await response.json()).data;
  expect(data.bottleneck.name).toBe('Painting');
  expect(data.stations).toHaveLength(4);
  expect(
    (
      await fixture.request('/planning/line', {
        method: 'POST',
        body: { ...defaultLine, stations: [] },
      })
    ).status
  ).toBe(400);
  const minted = await fixture.request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Planner',
      password: 'Test-only-password-2026',
      scopes: ['summary:read'],
      expiresInDays: 1,
    },
  });
  const secret = (await minted.json()).data.secret;
  expect(
    (
      await fixture.request('/planning/line', {
        method: 'POST',
        cookie: '',
        origin: '',
        body: defaultLine,
        headers: { Authorization: 'Bearer ' + secret },
      })
    ).status
  ).toBe(403);
});
