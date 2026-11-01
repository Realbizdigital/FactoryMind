import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OrderCostsPanel } from './order-costs';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { OrderCosts, Part, WorkOrder } from '@/server/operations';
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
  title: 'Replace bearing',
  status: 'open',
} as WorkOrder;
const parts = [
  { id: 'brg', sku: 'BRG', unit: 'each', onHand: 8, active: true },
  { id: 'old', sku: 'OLD', unit: 'each', onHand: 1, active: false },
] as Part[];
const costs: OrderCosts = {
  workOrderId: 'wo',
  parts: [
    {
      partId: 'brg',
      sku: 'BRG',
      name: 'Bearing',
      unit: 'each',
      quantity: 2,
      cost: 20,
    },
  ],
  labor: [
    {
      id: 'l1',
      workOrderId: 'wo',
      technician: 'Ana',
      performedAt: '2026-10-30T10:00:00.000Z',
      hours: 1.5,
      hourlyRate: 40,
      cost: 60,
      note: 'Diagnosis',
      createdAt: '2026-10-30T10:00:00.000Z',
    },
  ],
  totals: { partsCost: 20, laborHours: 1.5, laborCost: 60, totalCost: 80 },
};
const messages: string[] = [];
const errors: string[] = [];
const perform: Perform = async (run, success) => {
  try {
    const result = await run();
    messages.push(typeof success === 'function' ? success(result) : success);
  } catch (cause) {
    errors.push((cause as Error).message);
  }
};
function open(target = order) {
  messages.length = 0;
  errors.length = 0;
  const view = render(
    <OrderCostsPanel
      order={target}
      parts={parts}
      busy={false}
      perform={perform}
    />
  );
  const details = view.container.querySelector('details')!;
  details.open = true;
  return details;
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('loads costs once when opened and lists parts and labor', async () => {
  vi.mocked(apiRequest).mockResolvedValue(costs as never);
  const details = open();
  expect(
    await screen.findByText(/Total 80: parts 20, labor 60 for 1.5 h/)
  ).toBeInTheDocument();
  expect(screen.getByText('BRG Bearing: 2 each, 20')).toBeInTheDocument();
  expect(screen.getByText(/Ana, 1.5 h on/)).toHaveTextContent('60 (Diagnosis)');
  expect(screen.queryByRole('option', { name: /OLD/ })).not.toBeInTheDocument();
  // Closing and reopening fires toggle again; the loaded costs are reused.
  details.open = false;
  await new Promise((resolve) => setTimeout(resolve, 20));
  details.open = true;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(apiRequest).toHaveBeenCalledTimes(1);
});

it('books parts, logs labor and removes labor, replacing the totals each time', async () => {
  vi.mocked(apiRequest).mockResolvedValue(costs as never);
  open();
  await screen.findByText(/Total 80/);
  fill('Part to book', 'brg');
  fill('Booking', 'return');
  fill('Part quantity', '1');
  fireEvent.click(screen.getByRole('button', { name: 'Book parts' }));
  await waitFor(() => expect(messages).toContain('Parts returned to stock.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/parts', {
    method: 'POST',
    body: JSON.stringify({ partId: 'brg', quantity: 1, kind: 'return' }),
  });
  fill('Part to book', 'brg');
  fill('Part quantity', '2');
  fireEvent.click(screen.getByRole('button', { name: 'Book parts' }));
  await waitFor(() => expect(messages).toContain('Parts issued.'));
  fill('Technician', 'Ben');
  fill('Hours worked', '2');
  fireEvent.click(screen.getByRole('button', { name: 'Log labor' }));
  await waitFor(() => expect(messages).toContain('Labor logged.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/labor', {
    method: 'POST',
    body: JSON.stringify({ technician: 'Ben', hours: 2, hourlyRate: 0 }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Remove labor by Ana' }));
  await waitFor(() => expect(messages).toContain('Labor entry removed.'));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/wo/labor/l1', {
    method: 'DELETE',
  });
});

it('keeps the form on failure and explains cancelled orders and load errors', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(costs as never)
    .mockRejectedValueOnce(
      new BackendRequestError('Only 8 each of BRG are in stock.', 409)
    );
  open();
  await screen.findByText(/Total 80/);
  fill('Part to book', 'brg');
  fill('Part quantity', '99');
  fireEvent.click(screen.getByRole('button', { name: 'Book parts' }));
  await waitFor(() =>
    expect(errors).toEqual(['Only 8 each of BRG are in stock.'])
  );
  expect(screen.getByLabelText('Part quantity')).toHaveValue(99);
  cleanup();
  vi.mocked(apiRequest).mockResolvedValueOnce({ ...costs, labor: [] } as never);
  open({ ...order, status: 'cancelled' });
  expect(
    await screen.findByText('Reopen this work order to book parts or labor.')
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Book parts' })).toBeNull();
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Costs could not be loaded.'
  );
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Sign in again.', 401)
  );
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again.');
});
