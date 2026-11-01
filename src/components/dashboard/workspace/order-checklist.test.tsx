import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OrderChecklistPanel } from './order-checklist';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Checklist, WorkOrder } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const order = {
  id: 'wo',
  title: 'Guard inspection',
  status: 'in_progress',
  checklist: { total: 2, done: 1, requiredOpen: 1 },
} as WorkOrder;
const checklist: Checklist = {
  workOrderId: 'wo',
  total: 2,
  done: 1,
  requiredOpen: 1,
  items: [
    {
      id: 'a',
      position: 1,
      description: 'Apply lockout',
      required: true,
      done: true,
      doneAt: '2026-11-01T08:00:00.000Z',
      note: '',
    },
    {
      id: 'b',
      position: 2,
      description: 'Photograph gauges',
      required: false,
      done: false,
      doneAt: null,
      note: '',
    },
  ],
};
const messages: string[] = [];
const perform: Perform = async (run, success) => {
  await run();
  messages.push(typeof success === 'function' ? success(undefined) : success);
};
function open(target = order) {
  messages.length = 0;
  const view = render(
    <OrderChecklistPanel order={target} busy={false} perform={perform} />
  );
  const details = view.container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  return details;
}

it('summarizes progress before loading and lists steps once opened', async () => {
  vi.mocked(apiRequest).mockResolvedValue(checklist as never);
  render(<OrderChecklistPanel order={order} busy={false} perform={perform} />);
  expect(
    screen.getByText(
      'Checklist for Guard inspection (1 of 2 done, 1 required open)'
    )
  ).toBeInTheDocument();
  cleanup();
  open();
  expect(await screen.findByLabelText('Apply lockout')).toBeChecked();
  expect(
    screen.getByLabelText('Photograph gauges (optional)')
  ).not.toBeChecked();
});

it('ticks, unticks, adds and removes steps through the API', async () => {
  vi.mocked(apiRequest).mockResolvedValue(checklist as never);
  open();
  fireEvent.click(await screen.findByLabelText('Photograph gauges (optional)'));
  await waitFor(() => expect(messages).toContain('Checklist item done.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/checklist/b', {
    method: 'PATCH',
    body: JSON.stringify({ done: true }),
  });
  fireEvent.click(screen.getByLabelText('Apply lockout'));
  await waitFor(() => expect(messages).toContain('Checklist item reopened.'));
  fireEvent.change(screen.getByLabelText('New checklist step'), {
    target: { value: 'Test e-stop' },
  });
  fireEvent.click(screen.getByLabelText('Required to complete'));
  fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
  await waitFor(() => expect(messages).toContain('Checklist step added.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/checklist', {
    method: 'POST',
    body: JSON.stringify({ description: 'Test e-stop', required: false }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Remove step 2' }));
  await waitFor(() => expect(messages).toContain('Checklist item removed.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/checklist/b', {
    method: 'DELETE',
  });
});

it('is read-only for closed orders and reports load errors', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...checklist,
    items: [],
    total: 0,
    done: 0,
    requiredOpen: 0,
  } as never);
  open({ ...order, status: 'completed' });
  expect(
    await screen.findByText('Reopen this work order to change its checklist.')
  ).toBeInTheDocument();
  expect(screen.getByText('No checklist steps.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add step' })).toBeNull();
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Sign in again.', 401)
  );
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again.');
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Checklist could not be loaded.'
  );
});
