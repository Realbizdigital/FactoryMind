import assert from 'node:assert/strict';
import { request } from './harness.mjs';

/** Webhooks, the checklist gate on completing work and delivery retries. */
export async function checkWebhooks({ password, job }) {
  const privateHook = await request('/account/webhooks', {
    method: 'POST',
    body: {
      name: 'Metadata',
      url: 'https://169.254.169.254/latest',
      events: ['alert.opened'],
      password,
    },
  });
  assert.equal(privateHook.response.status, 400);
  const hook = await request('/account/webhooks', {
    method: 'POST',
    body: {
      name: 'Smoke receiver',
      url: 'https://factorymind-smoke.invalid/hook',
      events: ['work_order.completed'],
      password,
    },
  });
  assert.equal(hook.response.status, 201);
  assert.match(hook.data.secret, /^whsec_/);
  const step = await request(`/work-orders/${job.data.id}/checklist`, {
    method: 'POST',
    body: { description: 'Verify lockout' },
  });
  assert.equal(step.data.requiredOpen, 1);
  await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'in_progress', version: 1 },
  });
  const blocked = await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'completed', version: 2 },
  });
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.error.code, 'CHECKLIST_INCOMPLETE');
  await request(
    `/work-orders/${job.data.id}/checklist/${step.data.items[0].id}`,
    { method: 'PATCH', body: { done: true } }
  );
  const finished = await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'completed', version: 2 },
  });
  assert.equal(finished.data.status, 'completed');
  const hookPath = `/account/webhooks/${hook.data.webhook.id}`;
  const queued = await request(hookPath + '/deliveries');
  assert.deepEqual(
    queued.data.items.map((item) => item.event),
    ['work_order.completed']
  );
  // The .invalid name never resolves, so attempts fail and are retried later.
  const ping = await request(hookPath + '/test', { method: 'POST' });
  assert.equal(ping.data.attempts, 1);
  assert.equal(ping.data.status, 'pending');
  assert.ok(ping.data.error);
}
