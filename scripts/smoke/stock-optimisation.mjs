import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Stock optimisation over parts without a whole period of history. */
export async function checkStockOptimisation() {
  // Stock optimisation: parts registered just now have no whole period of history yet.
  const optimised = await request(
    '/inventory/optimisation?period=week&leadTimeDays=7&serviceLevel=0.99'
  );
  assert.equal(optimised.response.status, 200);
  assert.equal(optimised.data.parameters.periods, 52);
  assert.equal(optimised.data.parameters.serviceLevel, 0.99);
  const smokeBearing = optimised.data.items.find(
    (item) => item.sku === 'SMOKE-1'
  );
  assert.equal(smokeBearing.status, 'short-history');
  assert.equal(smokeBearing.demand.periods, 0);
  assert.equal(smokeBearing.recommended, null);
  assert.ok(optimised.data.summary.shortHistory >= 3);
  const apply = (version) =>
    request('/inventory/optimisation/apply', {
      method: 'POST',
      body: {
        parameters: optimised.data.parameters,
        parts: [{ partId: smokeBearing.partId, version }],
      },
    });
  assert.equal(
    (await apply(smokeBearing.version)).error.code,
    'NO_RECOMMENDATION'
  );
  assert.equal((await apply(1)).error.code, 'VERSION_CONFLICT');
  const outOfRange = await request('/inventory/optimisation?serviceLevel=0.5');
  assert.equal(outOfRange.response.status, 400);
}
