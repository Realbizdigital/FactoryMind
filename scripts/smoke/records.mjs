import assert from 'node:assert/strict';
import { request, session, url } from './harness.mjs';

/** Alerts, reports and work orders, and conditional requests on reports. */
export async function checkRecords({ id }) {
  const alerts = await request('/alerts?status=active');
  assert.equal(alerts.data.total, 1);
  assert.equal(alerts.data.items[0].lastValue, 50);
  assert.equal(alerts.data.items[0].occurrences, 1);
  const report = await request('/reports', {
    method: 'POST',
    body: {
      kind: 'planning',
      title: 'Smoke plan',
      summary: 'Disposable fixture',
      metrics: { goodUnits: 100 },
    },
  });
  assert.equal(report.response.status, 201);
  const order = await request('/work-orders', {
    method: 'POST',
    body: {
      title: 'Inspect motor',
      description: 'Disposable fixture',
      assetId: id,
    },
  });
  assert.equal(order.response.status, 201);
  assert.equal(
    (
      await request('/work-orders/' + order.data.id, {
        method: 'PATCH',
        body: { version: 1, status: 'in_progress' },
      })
    ).response.status,
    200
  );
  // Conditional requests through the production server, without the JSON helper:
  // a 304 has no body and a conditional DELETE has neither body nor Content-Type.
  const conditional = (resource, { method = 'GET', headers = {}, body } = {}) =>
    fetch(url + '/api/v1' + resource, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: url,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
  const reportPath = '/reports/' + report.data.id;
  const tagged = await conditional(reportPath);
  const etag = tagged.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{64}"$/);
  assert.equal(tagged.headers.get('cache-control'), 'private, no-cache');
  assert.match(tagged.headers.get('vary'), /Authorization, Cookie/);
  const revalidated = await conditional(reportPath, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(revalidated.status, 304);
  assert.equal(await revalidated.text(), '');
  assert.equal(revalidated.headers.get('etag'), etag);
  assert.equal(revalidated.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(revalidated.headers.get('x-frame-options'), 'DENY');
  assert.ok(revalidated.headers.get('x-request-id'));
  const reviewed = await conditional(reportPath, {
    method: 'PATCH',
    headers: { 'If-Match': 'W/"v1"' },
    body: { status: 'reviewed' },
  });
  assert.equal(reviewed.status, 200);
  assert.equal((await reviewed.json()).data.version, 2);
  const stale = await conditional(reportPath, {
    method: 'DELETE',
    headers: { 'If-Match': 'W/"v1"' },
  });
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).error.currentVersion, 2);
  assert.equal(stale.headers.get('etag'), null);
  assert.equal(stale.headers.get('cache-control'), 'no-store');
  assert.equal(
    (await conditional(reportPath, { headers: { 'If-None-Match': etag } }))
      .status,
    200
  );
  const disposable = await request('/reports', {
    method: 'POST',
    body: {
      kind: 'planning',
      title: 'Disposable plan',
      summary: 'Deleted by If-Match',
      metrics: { goodUnits: 1 },
    },
  });
  assert.equal(
    (
      await conditional('/reports/' + disposable.data.id, {
        method: 'DELETE',
        headers: { 'If-Match': 'W/"v1"' },
      })
    ).status,
    204
  );
}
