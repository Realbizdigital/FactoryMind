// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
import { digest } from './security';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
const password = 'Test-only-password-2026';
async function mint(
  scopes = ['assets:read'],
  assetId?: string,
  cookie?: string
) {
  const response = await fixture.request('/auth/tokens', {
    method: 'POST',
    cookie,
    body: {
      name: 'Test integration',
      password,
      scopes,
      expiresInDays: 7,
      ...(assetId ? { assetId } : {}),
    },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
function bearer(
  path: string,
  secret: string,
  method = 'GET',
  body?: unknown,
  origin = ''
) {
  return fixture.request(path, {
    cookie: '',
    origin,
    method,
    body,
    headers: { Authorization: 'Bearer ' + secret },
  });
}
async function asset(name = 'Motor') {
  return (
    await (
      await fixture.request('/assets', {
        method: 'POST',
        body: { name, equipmentType: 'Motor' },
      })
    ).json()
  ).data;
}
it('requires the current password and returns a secret exactly once', async () => {
  expect(
    (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Bad password',
          password: 'wrong',
          scopes: ['assets:read'],
          expiresInDays: 7,
        },
      })
    ).status
  ).toBe(401);
  const created = await mint();
  expect(created.secret).toMatch(/^fmk_[A-Za-z0-9_-]{43}$/);
  const row = fixture.db
    .prepare('SELECT token_hash FROM api_tokens WHERE id = ?')
    .get(created.token.id)!;
  expect(row.token_hash).toBe(digest(created.secret));
  expect(row.token_hash).not.toBe(created.secret);
  const listed = await fixture.request('/auth/tokens');
  const text = await listed.text();
  expect(text).not.toContain(created.secret);
  expect(text).not.toContain('token_hash');
  expect(text).not.toContain(password);
  expect(
    JSON.stringify((await (await fixture.request('/audit')).json()).data)
  ).not.toContain(created.secret);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(
    created.secret
  );
});
it('allows scoped machine reads without a browser Origin and blocks writes', async () => {
  await asset();
  const created = await mint();
  const response = await bearer('/assets', created.secret);
  expect(response.status).toBe(200);
  expect((await response.json()).data.total).toBe(1);
  const blocked = await bearer('/assets', created.secret, 'POST', {
    name: 'Forbidden',
    equipmentType: 'Motor',
  });
  expect(blocked.status).toBe(403);
  expect(blocked.headers.get('WWW-Authenticate')).toContain(
    'insufficient_scope'
  );
});
it('permits a narrowly scoped collector to submit only its asset telemetry', async () => {
  const first = await asset('First');
  const second = await asset('Second');
  const created = await mint(
    ['assets:read', 'telemetry:read', 'telemetry:write'],
    first.id
  );
  const listed = (await (await bearer('/assets', created.secret)).json()).data;
  expect(listed.total).toBe(1);
  expect(listed.items[0].id).toBe(first.id);
  expect((await bearer('/assets?offset=1', created.secret)).status).toBe(200);
  expect(
    (await (await bearer('/assets?offset=1', created.secret)).json()).data.items
  ).toEqual([]);
  expect((await bearer('/assets/' + second.id, created.secret)).status).toBe(
    404
  );
  const sample = {
    samples: [
      {
        recordedAt: new Date(fixture.now()).toISOString(),
        readings: { temperature: 75 },
      },
    ],
  };
  expect(
    (
      await bearer(
        '/assets/' + first.id + '/telemetry',
        created.secret,
        'POST',
        sample
      )
    ).status
  ).toBe(201);
  expect(
    (
      await bearer(
        '/assets/' + second.id + '/telemetry',
        created.secret,
        'POST',
        sample
      )
    ).status
  ).toBe(404);
  expect((await bearer('/summary', created.secret)).status).toBe(403);
});
it.each([
  { scopes: [] },
  { scopes: ['unknown'] },
  { scopes: ['assets:read', 'assets:read'] },
  { expiresInDays: 0 },
  { expiresInDays: 91 },
  { userId: 'assigned-owner' },
])('rejects invalid credential contracts %j', async (override) => {
  expect(
    (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Test',
          password,
          scopes: ['assets:read'],
          expiresInDays: 7,
          ...override,
        },
      })
    ).status
  ).toBe(400);
});
it('rejects foreign asset bindings and broad permissions on an asset-bound token', async () => {
  const owned = await asset();
  expect(
    (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Bad binding',
          password,
          scopes: ['reports:write'],
          expiresInDays: 7,
          assetId: owned.id,
        },
      })
    ).status
  ).toBe(400);
  expect(
    (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        cookie: fixture.bob.cookie,
        body: {
          name: 'Foreign binding',
          password,
          scopes: ['telemetry:write'],
          expiresInDays: 7,
          assetId: owned.id,
        },
      })
    ).status
  ).toBe(404);
});
it('never grants credential or account management through an API token', async () => {
  const created = await mint(['assets:read', 'reports:write', 'audit:read']);
  for (const [path, method] of [
    ['/auth/me', 'GET'],
    ['/auth/tokens', 'GET'],
    ['/auth/tokens', 'POST'],
    ['/auth/logout', 'POST'],
    ['/auth/password', 'POST'],
  ])
    expect(
      (
        await bearer(
          path,
          created.secret,
          method,
          method === 'POST' ? {} : undefined
        )
      ).status
    ).toBe(403);
});
it('rejects mixed credentials, invalid authorization and mismatched browser origins', async () => {
  const created = await mint(['assets:write']);
  expect(
    (
      await fixture.request('/assets', {
        headers: { Authorization: 'Bearer ' + created.secret },
      })
    ).status
  ).toBe(400);
  for (const authorization of [
    'Basic anything',
    'Bearer wrong',
    'Bearer ' + created.secret + ', duplicate',
  ]) {
    const response = await fixture.request('/assets', {
      cookie: '',
      headers: { Authorization: authorization },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('invalid_token');
  }
  expect(
    (
      await bearer(
        '/assets',
        created.secret,
        'POST',
        { name: 'No', equipmentType: 'Motor' },
        'https://attacker.test'
      )
    ).status
  ).toBe(403);
  expect(
    (
      await fixture.request('/assets?access_token=' + created.secret, {
        cookie: '',
      })
    ).status
  ).toBe(401);
});
it('enforces expiry and immediate idempotent revocation', async () => {
  const created = await mint();
  expect(
    (
      await fixture.request('/auth/tokens/' + created.token.id, {
        method: 'DELETE',
        cookie: fixture.bob.cookie,
      })
    ).status
  ).toBe(404);
  expect(
    (
      await fixture.request('/auth/tokens/' + created.token.id, {
        method: 'DELETE',
      })
    ).status
  ).toBe(200);
  expect(
    (
      await fixture.request('/auth/tokens/' + created.token.id, {
        method: 'DELETE',
      })
    ).status
  ).toBe(200);
  expect((await bearer('/assets', created.secret)).status).toBe(401);
  expect(
    fixture.db
      .prepare(
        "SELECT count(*) AS count FROM audit_events WHERE event = 'api_token.revoked'"
      )
      .get()!.count
  ).toBe(1);
  const expiring = await mint();
  fixture.advance(7 * 86400000);
  expect((await bearer('/assets', expiring.secret)).status).toBe(401);
});
it('revokes all integrations on password change but not ordinary browser logout', async () => {
  const first = await mint();
  const second = await mint();
  await fixture.request('/auth/password', {
    method: 'POST',
    body: {
      currentPassword: password,
      newPassword: 'Replacement-test-password-2026',
    },
  });
  expect((await bearer('/assets', first.secret)).status).toBe(401);
  expect((await bearer('/assets', second.secret)).status).toBe(401);
  const other = await mint(['assets:read'], undefined, fixture.bob.cookie);
  await fixture.request('/auth/logout-all', {
    method: 'POST',
    cookie: fixture.bob.cookie,
  });
  expect((await bearer('/assets', other.secret)).status).toBe(200);
});
it('supports explicit revoke-all and records only safe audit metadata', async () => {
  const first = await mint();
  await mint();
  const response = await fixture.request('/auth/tokens', { method: 'DELETE' });
  expect((await response.json()).data.revoked).toBe(2);
  expect((await bearer('/assets', first.secret)).status).toBe(401);
  const list = (await (await fixture.request('/auth/tokens')).json()).data
    .items;
  expect(
    list.every((token: { revokedAt: string }) => Boolean(token.revokedAt))
  ).toBe(true);
});
it('updates last-used metadata and enforces the per-token limit', async () => {
  const created = await mint();
  for (let index = 0; index < 60; index++)
    expect((await bearer('/assets', created.secret)).status).toBe(200);
  const throttled = await bearer('/assets', created.secret);
  expect(throttled.status).toBe(429);
  expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThan(0);
  const listed = (await (await fixture.request('/auth/tokens')).json()).data
    .items;
  expect(listed[0].lastUsedAt).toBe(new Date(fixture.now()).toISOString());
  fixture.advance(60000);
  expect((await bearer('/assets', created.secret)).status).toBe(200);
});
it('preserves account ownership even when read scopes are valid', async () => {
  const record = (
    await (
      await fixture.request('/reports', { method: 'POST', body: reportDraft })
    ).json()
  ).data;
  const other = await mint(['reports:read'], undefined, fixture.bob.cookie);
  expect((await bearer('/reports/' + record.id, other.secret)).status).toBe(
    404
  );
  expect(
    (await (await bearer('/reports', other.secret)).json()).data.total
  ).toBe(0);
});
it('limits the number of active credentials', async () => {
  for (let index = 0; index < 20; index++)
    fixture.db
      .prepare(
        'INSERT INTO api_tokens VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)'
      )
      .run(
        randomUUID(),
        fixture.alice.id,
        'Seed ' + index,
        digest('seed-' + index),
        'seed',
        '["assets:read"]',
        fixture.now(),
        fixture.now() + 86400000
      );
  expect(
    (
      await fixture.request('/auth/tokens', {
        method: 'POST',
        body: {
          name: 'Over limit',
          password,
          scopes: ['assets:read'],
          expiresInDays: 7,
        },
      })
    ).status
  ).toBe(409);
});
