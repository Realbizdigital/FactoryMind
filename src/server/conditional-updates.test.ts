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
const read = async (path: string) =>
  (await (await fixture.request(path)).json()).data;
const version = async (path: string) => (await read(path)).version;
const POINT = {
  energyType: 'electrical',
  location: 'MCC-3, bucket 12',
  method: 'Open the breaker, fit a personal lock and tag',
  verification: 'Press start at the local station; nothing moves',
};
const SCORES = {
  safety: 4,
  environment: 2,
  production: 3,
  cost: 3,
  likelihood: 2,
};

/**
 * Every resource with an optimistic-concurrency version: how to create one, a valid
 * PATCH body without the version, whether it can be deleted and, for a record without a
 * GET of its own, where its version is read.
 */
const versioned: Record<
  string,
  {
    create: () => Promise<string>;
    patch: object;
    remove?: boolean;
    version?: (path: string) => Promise<number>;
  }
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
  'crafts/:id': {
    create: () => created('/crafts', { name: 'Hydraulics' }),
    patch: { name: 'Hydraulic systems' },
    version: async (path) =>
      (await read('/crafts')).items.find(
        (craft: { id: string }) => path === '/crafts/' + craft.id
      ).version,
  },
  'technicians/:id': {
    create: () => created('/technicians', { name: 'Ana Ruiz' }),
    patch: { weeklyHours: 32 },
  },
  'sla/targets/:priority': {
    create: async () => '/sla/targets/high',
    patch: { responseHours: 4 },
    version: async (path) =>
      (await read('/sla/targets')).items.find(
        (target: { priority: string }) =>
          path === '/sla/targets/' + target.priority
      ).version,
  },
  'assets/:id/isolation-procedure': {
    create: async () =>
      '/assets/' + (await asset()).id + '/isolation-procedure',
    patch: { points: [POINT] },
  },
  'assets/:id/criticality': {
    create: async () => '/assets/' + (await asset()).id + '/criticality',
    patch: SCORES,
    version: async (path) =>
      (await read(path.replace(/\/criticality$/, ''))).criticality?.version ??
      0,
  },
};
const lowest = (pattern: string) =>
  apiRoutes.find((route) => route.pattern === pattern)!.versioned ===
  'from-zero'
    ? 0
    : 1;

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
    async (pattern, resource) => {
      const path = await resource.create();
      const current = () => (resource.version ?? version)(path);
      // A record every parent has reads as version 0 until it is first saved.
      const first = lowest(pattern);
      expect(await current()).toBe(first);
      const updated = await send(
        'PATCH',
        path,
        `W/"v${first}"`,
        resource.patch
      );
      expect(updated.status, await updated.clone().text()).toBe(200);
      expect(await current()).toBe(first + 1);
      const stale = await refused(
        send('PATCH', path, `W/"v${first}"`, resource.patch),
        412
      );
      expect(stale).toMatchObject({
        code: 'PRECONDITION_FAILED',
        currentVersion: first + 1,
      });
      const disagreeing = await refused(
        send('PATCH', path, `W/"v${first + 1}"`, {
          ...resource.patch,
          version: first,
        }),
        400
      );
      expect(disagreeing.code).toBe('PRECONDITION_MISMATCH');
      expect(await current(), 'refused requests change nothing').toBe(
        first + 1
      );
      if (!resource.remove) return;
      expect(
        (await refused(send('DELETE', path, `W/"v${first}"`), 412)).code
      ).toBe('PRECONDITION_FAILED');
      // The tag replaces the body: DELETE needs neither a body nor a Content-Type.
      const deleted = await send('DELETE', path, `W/"v${first + 1}"`);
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

  it('takes W/"v0" only for a record that is not saved yet', async () => {
    const targets = await versioned['sla/targets/:priority'].create();
    // Without If-Match the conflict names version 0, the tag to save it with.
    expect(
      await refused(
        send('PATCH', targets, null, { responseHours: 4, version: 3 }),
        409
      )
    ).toMatchObject({ code: 'VERSION_CONFLICT', currentVersion: 0 });
    expect(
      await refused(send('PATCH', targets, 'W/"v1"', { responseHours: 4 }), 412)
    ).toMatchObject({ code: 'PRECONDITION_FAILED', currentVersion: 0 });
    const criticality = await versioned['assets/:id/criticality'].create();
    expect((await send('PATCH', criticality, 'W/"v0"', SCORES)).status).toBe(
      200
    );
    const craft = await versioned['crafts/:id'].create();
    expect(
      (
        await refused(
          send('PATCH', craft, 'W/"v0"', { name: 'Pneumatics' }),
          400
        )
      ).code
    ).toBe('INVALID_PRECONDITION');
  });

  it('keeps the body version on permit actions', async () => {
    const procedure =
      await versioned['assets/:id/isolation-procedure'].create();
    await send('PATCH', procedure, 'W/"v0"', { points: [POINT] });
    const order = await created('/work-orders', {
      title: 'Replace die',
      assetId: procedure.split('/')[2],
    });
    const permit = await created('/permits', {
      workOrderId: order.split('/').pop(),
    });
    const applied = { position: 1, step: 'applied', by: 'Ana Ruiz' };
    // A step or a close changes the permit, but targets a sub-resource of its own.
    const tagged = await fixture.request(permit + '/steps', {
      method: 'POST',
      body: applied,
      headers: { 'If-Match': 'W/"v1"' },
    });
    expect(tagged.status).toBe(400);
    expect((await tagged.json()).error.code).toBe('INVALID_PRECONDITION');
    const stale = await fixture.request(permit + '/steps', {
      method: 'POST',
      body: { ...applied, version: 2 },
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toMatchObject({
      code: 'VERSION_CONFLICT',
      currentVersion: 1,
    });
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
