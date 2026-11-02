import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Purchase orders drafted from reorder suggestions, placed and received into stock. */
export async function checkPurchasing() {
  // Purchasing: draft from the reorder suggestion, place it, receive it into stock.
  const gasket = await request('/parts', {
    method: 'POST',
    body: {
      sku: 'SMOKE-2',
      name: 'Smoke gasket',
      unitCost: 8,
      initialQuantity: 1,
      reorderPoint: 3,
      reorderQuantity: 5,
    },
  });
  const suggested = await request('/purchase-orders/from-reorder', {
    method: 'POST',
    body: { supplier: 'Smoke supplies' },
  });
  assert.equal(suggested.response.status, 201);
  assert.deepEqual(
    suggested.data.lines.map((line) => [line.sku, line.quantity]),
    [['SMOKE-2', 5]]
  );
  const placed = await request(`/purchase-orders/${suggested.data.id}`, {
    method: 'PATCH',
    body: { status: 'ordered', version: suggested.data.version },
  });
  assert.equal(placed.data.status, 'ordered');
  const covered = await request(`/parts/${gasket.data.id}`);
  assert.equal(covered.data.onOrder, 5);
  assert.equal(covered.data.reorderNeeded, false);
  const receipts = `/purchase-orders/${suggested.data.id}/receipts`;
  const lineId = suggested.data.lines[0].id;
  const firstDelivery = {
    lines: [{ lineId, quantity: 2 }],
    version: placed.data.version,
  };
  const partial = await request(receipts, {
    method: 'POST',
    body: firstDelivery,
  });
  assert.equal(partial.data.status, 'partially_received');
  // A retried receipt carries the old version and is refused, not posted twice.
  const replayed = await request(receipts, {
    method: 'POST',
    body: firstDelivery,
  });
  assert.equal(replayed.response.status, 409);
  assert.equal(replayed.error.code, 'VERSION_CONFLICT');
  const delivered = await request(receipts, {
    method: 'POST',
    body: { lines: [{ lineId, quantity: 3 }], version: partial.data.version },
  });
  assert.equal(delivered.response.status, 201);
  assert.equal(delivered.data.status, 'received');
  const restocked = await request(`/parts/${gasket.data.id}`);
  assert.equal(restocked.data.onHand, 6);
  assert.equal(restocked.data.onOrder, 0);
}
