// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
import { alertHelpers } from '@/test/alert-helpers';
import { apiRoutes } from './routes';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const { asset, rule, ingest } = alertHelpers(() => fixture);
const password = 'Test-only-password-2026';
const HOUR = 3600000;

/** Create a record and return its path; webhooks answer `{ webhook, secret }`. */
async function created(path: string, body: unknown) {
  const response = await fixture.request(path, { method: 'POST', body });
  expect(response.status, await response.clone().text()).toBe(201);
  const { data } = await response.json();
  return path + '/' + (data.webhook ?? data).id;
}
function send(
  method: 'PATCH' | 'DELETE',
  path: string,
  tag: string | null,
  body?: unknown
) {
  return fixture.request(path, {
    method,
    body,
    headers: tag === null ? {} : { 'If-Match': tag },
  });
}
async function refused(response: Promise<Response>, status: number) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  return (await value.json()).error;
}
const version = async (path: string) =>
  (await (await fixture.request(path)).json()).data.version;

/**
 * Every resource with an optimistic-concurrency version: how to create one, a valid
 * PATCH body without the version, and whether it can be deleted.
 */
const versioned: Record<
  string,
  { create: () => Promise<string>; patch: object; remove?: boolean }
> = {
  'assets/:id': {
    create: () => created('/assets', { name: 'Press', equipmentType: 'Press' }),
    patch: { name: 'Stamping press' },
  },
  'work-orders/:id': {
    create: () => created('/work-orders', { title: 'Inspect bearings' }),
    patch: { title: 'Replace bearings' },
  },
  'meter-plans/:id': {
    create: async () =>
      created('/meter-plans', {
        assetId: (await asset()).id,
        title: 'Change oil',
        metric: 'run_hours',
        interval: 500,
        nextDue: 500,
      }),
    patch: { title: 'Change oil and filter' },
  },
  'alert-rules/:id': {
    create: async () => '/alert-rules/' + (await rule((await asset()).id)).id,
    patch: { name: 'Very hot bearing' },
    remove: true,
  },
  'alerts/:id': {
    create: async () => {
      const value = await asset();
      await rule(value.id);
      await ingest(value.id, [[0, { temperature: 100 }]]);
      const alerts = await (await fixture.request('/alerts')).json();
      return '/alerts/' + alerts.data.items[0].id;
    },
    patch: { status: 'acknowledged' },
  },
  'maintenance-schedules/:id': {
    create: () =>
      created('/maintenance-schedules', {
        title: 'Lubricate bearings',
        intervalDays: 30,
        firstDueAt: new Date(fixture.now() + 240 * HOUR).toISOString(),
      }),
    patch: { title: 'Grease bearings' },
    remove: true,
  },
  'production-runs/:id': {
    create: async () =>
      created('/production-runs', {
        assetId: (await asset()).id,
        startedAt: new Date(fixture.now() - 9 * HOUR).toISOString(),
        endedAt: new Date(fixture.now() - HOUR).toISOString(),
        plannedMinutes: 480,
        downtimeMinutes: 60,
        idealCycleSeconds: 30,
        totalCount: 700,
        goodCount: 665,
      }),
    patch: { notes: 'Counted by hand' },
    remove: true,
  },
  'parts/:id': {
    create: () => created('/parts', { sku: 'BRG-6204', name: 'Bearing' }),
    patch: { name: 'Bearing 6204' },
  },
  'purchase-orders/:id': {
    create: async () => {
      const part = await created('/parts', { sku: 'BLT-1', name: 'Belt' });
      return created('/purchase-orders', {
        supplier: 'Acme Bearings',
        lines: [{ partId: part.split('/').pop(), quantity: 2 }],
      });
    },
    patch: { note: 'Deliver to gate 2' },
  },
  'reports/:id': {
    create: () => created('/reports', reportDraft),
    patch: { title: 'Reviewed plan' },
    remove: true,
  },
  'account/webhooks/:id': {
    create: () =>
      created('/account/webhooks', {
        name: 'Pager',
        url: 'https://hooks.example.com/pager',
        events: ['alert.opened'],
        password,
      }),
    patch: { name: 'Night pager' },
    remove: true,
  },
};

describe('conditional updates', () => {
  it('covers every versioned resource of the route table', () => {
    expect(
      apiRoutes
        .filter((route) => route.versioned)
        .map((route) => route.pattern)
        .sort()
    ).toEqual(Object.keys(versioned).sort());
  });

  it.each(Object.entries(versioned))(
    'updates and deletes %s with If-Match and refuses a stale tag',
    async (_, resource) => {
      const path = await resource.create();
      expect(await version(path)).toBe(1);
      const updated = await send('PATCH', path, 'W/"v1"', resource.patch);
      expect(updated.status, await updated.clone().text()).toBe(200);
      expect((await updated.json()).data.version).toBe(2);
      const stale = await refused(
        send('PATCH', path, 'W/"v1"', resource.patch),
        412
      );
      expect(stale).toMatchObject({
        code: 'PRECONDITION_FAILED',
        currentVersion: 2,
      });
      const disagreeing = await refused(
        send('PATCH', path, 'W/"v2"', { ...resource.patch, version: 1 }),
        400
      );
      expect(disagreeing.code).toBe('PRECONDITION_MISMATCH');
      expect(await version(path), 'refused requests change nothing').toBe(2);
      if (!resource.remove) return;
      expect((await refused(send('DELETE', path, 'W/"v1"'), 412)).code).toBe(
        'PRECONDITION_FAILED'
      );
      // The tag replaces the body: DELETE needs neither a body nor a Content-Type.
      const deleted = await send('DELETE', path, 'W/"v2"');
      expect(deleted.status).toBeLessThan(300);
      expect((await fixture.request(path)).status).toBe(404);
    }
  );

  it('accepts a body version that agrees with If-Match', async () => {
    const path = await versioned['reports/:id'].create();
    const response = await send('PATCH', path, 'W/"v1"', {
      title: 'Agreed',
      version: 1,
    });
    expect(response.status).toBe(200);
    expect((await send('DELETE', path, 'W/"v2"', { version: 2 })).status).toBe(
      204
    );
  });

  it('keeps the body version working without If-Match', async () => {
    const path = await versioned['reports/:id'].create();
    const stale = await refused(
      send('PATCH', path, null, { title: 'Old copy', version: 2 }),
      409
    );
    expect(stale).toMatchObject({
      code: 'VERSION_CONFLICT',
      currentVersion: 1,
    });
    expect((await refused(send('DELETE', path, null), 415)).code).toBe(
      'UNSUPPORTED_MEDIA_TYPE'
    );
  });

  it('rejects malformed tags and If-Match where nothing is versioned', async () => {
    const path = await versioned['assets/:id'].create();
    for (const tag of [
      '"v1"',
      'W/"1"',
      '*',
      'W/"v1", W/"v2"',
      'W/"v0"',
      'W/"v99999999999999999"',
    ]) {
      const error = await refused(
        send('PATCH', path, tag, { name: 'Renamed' }),
        400
      );
      expect(error.code, tag).toBe('INVALID_PRECONDITION');
    }
    for (const [method, target] of [
      ['GET', path],
      ['POST', '/assets'],
      ['PATCH', '/account/team'],
    ]) {
      const response = await fixture.request(target, {
        method,
        body: method === 'GET' ? undefined : {},
        headers: { 'If-Match': 'W/"v1"' },
      });
      expect(response.status, `${method} ${target}`).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_PRECONDITION');
    }
    const report = await versioned['reports/:id'].create();
    const response = await fixture.request(report, {
      method: 'DELETE',
      headers: { 'If-Match': 'W/"v1"', 'Content-Type': 'text/plain' },
    });
    expect(response.status).toBe(415);
    expect(await version(path)).toBe(1);
  });

  it('answers 404, not 412, for another account and accepts tokens', async () => {
    const path = await versioned['assets/:id'].create();
    const foreign = await fixture.request(path, {
      method: 'PATCH',
      cookie: fixture.bob.cookie,
      body: { name: 'Taken' },
      headers: { 'If-Match': 'W/"v9"' },
    });
    expect(foreign.status).toBe(404);
    const minted = await (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Planner',
          password,
          scopes: ['assets:write'],
          expiresInDays: 1,
        },
      })
    ).json();
    const integration = await fixture.request(path, {
      method: 'PATCH',
      cookie: '',
      origin: '',
      body: { name: 'Renamed by integration' },
      headers: {
        Authorization: 'Bearer ' + minted.data.secret,
        'If-Match': 'W/"v1"',
      },
    });
    expect(integration.status).toBe(200);
    expect((await integration.json()).data.version).toBe(2);
  });
});
