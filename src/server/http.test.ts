// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
import { readJson } from './http';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
it('rejects oversized streamed bodies even when Content-Length lies', async () => {
  const request = new Request(fixture.config.origin + '/api/v1/reports', {
    method: 'POST',
    headers: {
      origin: fixture.config.origin,
      cookie: fixture.alice.cookie,
      'content-type': 'application/json',
      'content-length': '1',
    },
    body: JSON.stringify({ ...reportDraft, summary: 'x'.repeat(13000) }),
  });
  expect((await fixture.api(request)).status).toBe(413);
});
it('returns stable JSON errors for malformed JSON and unsupported media types', async () => {
  const base = {
    method: 'POST',
    headers: {
      cookie: fixture.alice.cookie,
      origin: fixture.config.origin,
      'content-type': 'application/json',
    },
    body: '{broken',
  };
  const response = await fixture.api(
    new Request(fixture.config.origin + '/api/v1/reports', base)
  );
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe('INVALID_JSON');
  expect(
    (
      await fixture.api(
        new Request(fixture.config.origin + '/api/v1/reports', {
          ...base,
          headers: { ...base.headers, 'content-type': 'text/plain' },
        })
      )
    ).status
  ).toBe(415);
});
it('rejects duplicate queries, invalid IDs and unsupported methods', async () => {
  expect((await fixture.request('/reports?limit=1&limit=2')).status).toBe(400);
  expect((await fixture.request('/reports/not-a-uuid')).status).toBe(400);
  const response = await fixture.request('/assets', {
    method: 'DELETE',
    body: {},
  });
  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('GET, POST');
  expect((await fixture.request('/not-a-resource')).status).toBe(404);
});
it('rejects missing Origin on writes but allows authenticated reads', async () => {
  const request = new Request(fixture.config.origin + '/api/v1/reports', {
    method: 'POST',
    headers: {
      cookie: fixture.alice.cookie,
      'content-type': 'application/json',
    },
    body: JSON.stringify(reportDraft),
  });
  expect((await fixture.api(request)).status).toBe(403);
  expect((await fixture.request('/reports', { origin: '' })).status).toBe(200);
});
it('does not leak SQL errors or secrets through an internal error response', async () => {
  fixture.db.exec('DROP TABLE reports');
  const response = await fixture.request('/reports');
  expect(response.status).toBe(500);
  const body = await response.text();
  expect(body).not.toContain('no such table');
  expect(body).not.toContain(fixture.alice.token);
  expect(body).not.toContain(fixture.alice.email);
});
it('denies unauthenticated paid AI requests before any provider work', async () => {
  expect(
    (
      await fixture.request('/analysis/fault', {
        method: 'POST',
        cookie: '',
        body: {},
      })
    ).status
  ).toBe(401);
  expect(
    fixture.db
      .prepare(
        "SELECT count(*) AS count FROM rate_counters WHERE scope = 'ai-day'"
      )
      .get()!.count
  ).toBe(0);
});
it('handles missing JSON bodies explicitly', async () => {
  await expect(
    readJson(
      new Request('http://localhost', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      })
    )
  ).rejects.toThrow('JSON request body is required');
});
