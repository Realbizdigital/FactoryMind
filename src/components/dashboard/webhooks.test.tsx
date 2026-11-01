import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Webhooks } from './webhooks';
import { apiRequest } from '@/lib/api-client';
import type { Webhook, WebhookDelivery } from '@/server/operations';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const hook: Webhook = {
  id: 'hook-1',
  name: 'Pager',
  url: 'https://hooks.example.com/pager',
  events: ['alert.opened', 'part.reorder_needed'],
  enabled: true,
  secretPrefix: 'whsec_abcdef',
  failureStreak: 2,
  lastDeliveryAt: '2026-10-28T00:00:00.000Z',
  lastStatus: 'failed',
  pending: 1,
  version: 3,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};
const delivery = (status: WebhookDelivery['status']): WebhookDelivery => ({
  id: 'delivery-' + status,
  webhookId: 'hook-1',
  event: 'alert.opened',
  status,
  attempts: 2,
  nextAttemptAt: null,
  responseStatus: 500,
  error: 'The endpoint answered HTTP 500.',
  payload: {},
  createdAt: '2026-10-28T00:00:00.000Z',
  completedAt: null,
});
function route(responses: Record<string, unknown>) {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    for (const [prefix, value] of Object.entries(responses))
      if (path.startsWith(prefix))
        return typeof value === 'function' ? value() : value;
    return { items: [hook] };
  });
}

it('creates a webhook for the chosen events and shows the secret once', async () => {
  route({ '/account/webhooks': { items: [], secret: 'whsec_new-secret' } });
  render(<Webhooks />);
  expect(await screen.findByText('No webhooks yet.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Webhook name'), {
    target: { value: 'Pager' },
  });
  fireEvent.change(screen.getByLabelText('Endpoint URL'), {
    target: { value: 'https://hooks.example.com/pager' },
  });
  fireEvent.change(screen.getByLabelText('Current password for webhooks'), {
    target: { value: 'secret-password' },
  });
  fireEvent.click(screen.getByLabelText('Work order completed'));
  fireEvent.click(screen.getByLabelText('Alert opened'));
  fireEvent.click(screen.getByRole('button', { name: 'Create webhook' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/webhooks', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Pager',
        url: 'https://hooks.example.com/pager',
        events: ['work_order.completed'],
        password: 'secret-password',
      }),
    })
  );
  expect(await screen.findByLabelText('Webhook signing secret')).toHaveValue(
    'whsec_new-secret'
  );
  expect(screen.getByRole('status')).toHaveTextContent('Webhook created.');
  fireEvent.click(
    screen.getByRole('button', { name: 'Forget displayed secret' })
  );
  expect(screen.queryByLabelText('Webhook signing secret')).toBeNull();
  // Without any event the form cannot be submitted.
  fireEvent.click(screen.getByLabelText('Work order completed'));
  expect(screen.getByRole('button', { name: 'Create webhook' })).toBeDisabled();
});

it('tests, disables, deletes and redelivers', async () => {
  route({
    '/account/webhooks/hook-1/test': delivery('failed'),
    '/account/webhooks/hook-1/deliveries?': {
      items: [delivery('failed'), delivery('pending')],
    },
  });
  render(<Webhooks />);
  expect(await screen.findByText('Pager')).toBeInTheDocument();
  expect(
    screen.getByText(/Alert opened, Part reached its reorder point\./)
  ).toHaveTextContent('2 event(s) in a row could not be delivered.');
  fireEvent.click(
    screen.getByRole('button', { name: 'Send test event to Pager' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Test event not delivered: The endpoint answered HTTP 500.'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Disable Pager' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/webhooks/hook-1', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false, version: 3 }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete Pager' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm deleting Pager' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/webhooks/hook-1', {
      method: 'DELETE',
      body: JSON.stringify({ version: 3 }),
    })
  );
  fireEvent.click(
    screen.getByText('Recent deliveries and signing secret for Pager')
  );
  const summary = screen
    .getByText('Recent deliveries and signing secret for Pager')
    .closest('details')!;
  summary.open = true;
  fireEvent(summary, new Event('toggle'));
  expect(
    await screen.findByText(/alert.opened: failed \(HTTP 500\), 2 attempts/)
  ).toBeInTheDocument();
  // Only finished deliveries can be sent again.
  const redeliver = screen.getAllByRole('button', { name: 'Redeliver' });
  expect(redeliver).toHaveLength(1);
  fireEvent.click(redeliver[0]);
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      '/account/webhooks/hook-1/deliveries/delivery-failed/redeliver',
      { method: 'POST' }
    )
  );
  fireEvent.change(
    screen.getByLabelText('Password to replace the signing secret'),
    { target: { value: 'pw' } }
  );
  vi.mocked(apiRequest).mockResolvedValueOnce({ secret: 'whsec_rotated' });
  fireEvent.click(
    screen.getByRole('button', { name: 'Replace signing secret' })
  );
  expect(await screen.findByLabelText('Webhook signing secret')).toHaveValue(
    'whsec_rotated'
  );
});

it('reports a failed load', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('Sign in first.'));
  render(<Webhooks />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in first.');
});
