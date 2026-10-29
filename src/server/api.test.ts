// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { createApi } from './api';
import { createServiceLogger, logPath } from './logger';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
let events: Record<string, unknown>[];
beforeEach(async () => {
  fixture = await backendFixture();
  events = [];
});
afterEach(() => fixture.db.close());
function request(resource: string, method = 'GET', body?: unknown) {
  const log = createServiceLogger({
    write: (value) => {
      events.push(JSON.parse(value));
    },
  });
  return createApi(
    fixture.db,
    fixture.config,
    fixture.now,
    log
  )(
    new Request(fixture.config.origin + '/api/v1' + resource, {
      method,
      headers: {
        Cookie: fixture.alice.cookie,
        Origin: fixture.config.origin,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
}
it('emits correlated structured request events without query or credential contents', async () => {
  const response = await request('/assets?search=private-value');
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({
    service: 'factorymind',
    level: 30,
    event: 'backend.request',
    status: 400,
    path: '/api/v1/assets',
    requestId: response.headers.get('X-Request-ID'),
  });
  expect(JSON.stringify(events)).not.toContain('private-value');
  expect(JSON.stringify(events)).not.toContain(fixture.alice.token);
});
it('logs typed API failures with their code and correlation ID', async () => {
  const response = await request('/assets', 'DELETE');
  const event = events.find((value) => value.event === 'backend.failure');
  expect(event).toMatchObject({
    level: 40,
    code: 'METHOD_NOT_ALLOWED',
    status: 405,
    requestId: response.headers.get('X-Request-ID'),
  });
});
it('tracks unexpected failures without SQL, filenames, messages, stacks or request bodies', async () => {
  fixture.db.exec('DROP TABLE reports');
  const response = await request('/reports');
  expect(response.status).toBe(500);
  expect(
    events.find((value) => value.event === 'backend.failure')
  ).toMatchObject({
    level: 50,
    code: 'INTERNAL_ERROR',
    requestId: response.headers.get('X-Request-ID'),
  });
  expect(JSON.stringify(events)).not.toMatch(
    /no such table|sqlite|stack|password/
  );
});
it('records validation failures without echoing submitted passwords', async () => {
  await request('/auth/login', 'POST', { password: 'private-password-value' });
  expect(events[0]).toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  expect(JSON.stringify(events)).not.toContain('private-password-value');
});
it('redacts common sensitive fields as a second line of defense', () => {
  const log = createServiceLogger({
    write: (value) => {
      events.push(JSON.parse(value));
    },
  });
  log.info({
    event: 'fixture',
    password: 'private',
    token: 'private',
    headers: { cookie: 'private', authorization: 'private' },
    nested: { secret: 'private' },
  });
  expect(JSON.stringify(events)).not.toContain('private');
});
it('replaces identifiers and suppresses unknown paths', () => {
  expect(
    logPath(
      new Request(
        'http://localhost/api/v1/assets/11111111-1111-4111-8111-111111111111/telemetry'
      )
    )
  ).toBe('/api/v1/assets/:id/telemetry');
  expect(
    logPath(new Request('http://localhost/api/v1/private-token-value'))
  ).toBe('/api/v1/:unmatched');
});

it('does not log arbitrary HTTP method tokens', async () => {
  await request('/assets', 'PRIVATE-METHOD-TOKEN');
  expect(
    events.find((value) => value.event === 'backend.request')
  ).toMatchObject({ method: 'OTHER' });
  expect(JSON.stringify(events)).not.toContain('PRIVATE-METHOD-TOKEN');
});
