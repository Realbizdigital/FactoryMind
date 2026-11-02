import assert from 'node:assert/strict';
import { metricsToken, session, url } from './harness.mjs';

/** The account export and access to the metrics endpoint. */
export async function checkAccountExport() {
  const exported = await fetch(url + '/api/v1/account/export', {
    headers: { Cookie: session.cookie },
  });
  assert.equal(exported.status, 200);
  // Opened as a plain link, so no browser cache may keep it.
  assert.equal(exported.headers.get('cache-control'), 'no-store');
  assert.equal(exported.headers.get('etag'), null);
  const portable = await exported.json();
  assert.equal(portable.format, 'factorymind.account-export');
  assert.equal(portable.assets.length, 2);
  const scrape = await fetch(url + '/api/metrics', {
    headers: metricsToken ? { Authorization: 'Bearer ' + metricsToken } : {},
  });
  if (metricsToken) {
    assert.equal(scrape.status, 200);
    assert.match(
      await scrape.text(),
      /factorymind_http_requests_total\{method="POST",route="\/api\/v1\/alert-rules",status="201"\} 1/
    );
    assert.equal((await fetch(url + '/api/metrics')).status, 401);
  } else assert.equal(scrape.status, 404);
}
