import assert from 'node:assert/strict';
import { request, session, url } from './harness.mjs';

/** Lockout/tagout: permits to work with every point applied and verified. */
export async function checkPermits() {
  // Lockout/tagout: work on a press with an isolation procedure starts only under a
  // permit with every point applied and verified, and completes once it is closed.
  const smokePress = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke press', equipmentType: 'Press' },
  });
  const procedure = await request(
    `/assets/${smokePress.data.id}/isolation-procedure`,
    {
      method: 'PATCH',
      body: {
        points: [
          {
            energyType: 'electrical',
            location: 'Smoke panel, breaker 4',
            method: 'Open the breaker, fit a lock and tag',
            verification: 'Press start; nothing moves',
          },
        ],
        version: 0,
      },
    }
  );
  assert.equal(procedure.data.version, 1);
  const dieChange = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke die change', assetId: smokePress.data.id },
  });
  assert.equal(dieChange.data.isolation.required, true);
  const startDie = () =>
    request(`/work-orders/${dieChange.data.id}`, {
      method: 'PATCH',
      body: { status: 'in_progress', version: dieChange.data.version },
    });
  assert.equal((await startDie()).error.code, 'PERMIT_REQUIRED');
  let permit = (
    await request('/permits', {
      method: 'POST',
      body: { workOrderId: dieChange.data.id },
    })
  ).data;
  assert.equal(permit.number, 'PTW-000001');
  for (const step of ['applied', 'verified'])
    permit = (
      await request(`/permits/${permit.id}/steps`, {
        method: 'POST',
        body: {
          position: 1,
          step,
          by: 'Smoke fitter',
          version: permit.version,
        },
      })
    ).data;
  assert.equal(permit.isolated, true);
  const runningDie = await startDie();
  assert.equal(runningDie.data.status, 'in_progress');
  const completeDie = () =>
    request(`/work-orders/${dieChange.data.id}`, {
      method: 'PATCH',
      body: { status: 'completed', version: runningDie.data.version },
    });
  assert.equal((await completeDie()).error.code, 'PERMIT_OPEN');
  permit = (
    await request(`/permits/${permit.id}/steps`, {
      method: 'POST',
      body: {
        position: 1,
        step: 'removed',
        by: 'Smoke fitter',
        version: permit.version,
      },
    })
  ).data;
  const closedPermit = await request(`/permits/${permit.id}/close`, {
    method: 'POST',
    body: { version: permit.version },
  });
  assert.equal(closedPermit.data.status, 'closed');
  assert.equal((await completeDie()).data.status, 'completed');
  const printable = await fetch(`${url}/permits/${permit.id}`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(printable.status, 200);
  assert.match(printable.headers.get('content-type'), /text\/html/);
  assert.equal(printable.headers.get('x-frame-options'), 'DENY');
  return { smokePress, permit };
}
