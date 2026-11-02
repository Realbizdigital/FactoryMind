import assert from 'node:assert/strict';
import { collect, initialState } from '../audit-collector.mjs';
import { request, url } from './harness.mjs';

/** The audit chain, the audit stream and its collector. */
export async function checkAudit({ password }) {
  const chain = await request('/audit/verify');
  assert.equal(chain.data.verified, true);
  assert.ok(chain.data.checked > 10);
  // A SIEM collector with an audit:read token follows the stream and reaches the head
  // the server verifies.
  const siem = await request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Smoke SIEM',
      password,
      expiresInDays: 1,
      scopes: ['audit:read'],
    },
  });
  assert.equal(siem.response.status, 201);
  const collected = [];
  const collection = await collect({
    origin: url,
    token: siem.data.secret,
    state: initialState(),
    fetch,
    sleep: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
    write: (records) => collected.push(...records),
    save: () => {},
  });
  assert.equal(collection.problem, null);
  assert.equal(collected.length, collection.head);
  assert.equal(collected.at(-1).event, 'api_token.created');
  const verifiedHead = (await request('/audit/verify')).data.head;
  assert.deepEqual(
    { seq: collection.state.next, hash: collection.state.hash },
    verifiedHead
  );
  const cef = await fetch(url + '/api/v1/audit/stream?format=cef&limit=1', {
    headers: { Authorization: 'Bearer ' + siem.data.secret },
  });
  assert.equal(cef.status, 200);
  assert.equal(cef.headers.get('x-audit-next'), '1');
  assert.match(
    await cef.text(),
    /^CEF:0\|FactoryMind\|FactoryMind\|\d+\.\d+\.\d+\|account\.created\|account\.created\|5\|rt=\d+ .* cs4Label=hash cs4=[0-9a-f]{64}\n$/
  );
}
