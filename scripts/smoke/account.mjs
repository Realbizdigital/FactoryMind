import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { invitation, request, url } from './harness.mjs';

/** Security headers, the API description, registration, sign-in, the asset hierarchy and Origin checks. */
export async function checkAccount() {
  const health = await fetch(url + '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('x-powered-by'), null);
  const specification = await (await fetch(url + '/api/openapi')).json();
  assert.ok(specification.paths['/api/v1/auth/tokens']);
  assert.equal(
    (await request('/assets', { noAuth: true })).response.status,
    401
  );
  const email = `smoke-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString('hex');
  assert.equal(
    (
      await request('/auth/register', {
        method: 'POST',
        body: {
          email,
          name: 'Release smoke fixture',
          password,
          registrationToken: invitation,
        },
      })
    ).response.status,
    201
  );
  const signedIn = await request('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(signedIn.response.status, 200);
  assert.match(
    signedIn.response.headers.get('set-cookie'),
    /HttpOnly; SameSite=Lax/
  );
  const asset = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke motor', equipmentType: 'Motor' },
  });
  assert.equal(asset.response.status, 201);
  const id = asset.data.id;
  const bearing = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke bearing', equipmentType: 'Bearing', parentId: id },
  });
  assert.equal(bearing.response.status, 201);
  const tree = await request(`/assets/${bearing.data.id}/hierarchy`);
  assert.deepEqual(
    tree.data.ancestors.map((item) => item.name),
    ['Smoke motor']
  );
  assert.equal(
    (
      await request(`/assets/${id}`, {
        method: 'PATCH',
        body: { parentId: bearing.data.id, version: 1 },
      })
    ).response.status,
    409
  );
  assert.equal(
    (
      await request('/assets', {
        method: 'POST',
        origin: 'https://foreign.example',
        body: { name: 'Denied', equipmentType: 'Motor' },
      })
    ).response.status,
    403
  );
  return { password, signedIn, id };
}
