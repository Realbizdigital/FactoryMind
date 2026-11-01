import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InventorySection } from './inventory';
import { apiRequest } from '@/lib/api-client';
import type { Part } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const base: Part = {
  id: 'oil',
  sku: 'OIL-46',
  name: 'Hydraulic oil',
  unit: 'litre',
  unitCost: 3.5,
  onHand: 12,
  reorderPoint: 20,
  reorderQuantity: 60,
  location: 'Store A',
  active: true,
  onOrder: 0,
  belowReorderPoint: true,
  reorderNeeded: true,
  suggestedOrderQuantity: 60,
  stockValue: 42,
  version: 4,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};
const parts: Part[] = [
  base,
  {
    ...base,
    id: 'brg',
    sku: 'BRG-6204',
    name: 'Bearing',
    unit: 'each',
    location: '',
    onHand: 8,
    reorderPoint: 4,
    belowReorderPoint: false,
    reorderNeeded: false,
    suggestedOrderQuantity: 0,
    stockValue: 80,
    version: 2,
  },
  {
    ...base,
    id: 'old',
    sku: 'OLD-1',
    active: false,
    belowReorderPoint: false,
    reorderNeeded: false,
    suggestedOrderQuantity: 0,
    stockValue: 0,
  },
];
const messages: string[] = [];
const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
function view(items = parts) {
  messages.length = 0;
  render(<InventorySection parts={items} busy={false} perform={perform} />);
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('summarizes stock value, reorder needs and part states', () => {
  view();
  expect(screen.getByRole('note')).toHaveTextContent(
    '3 parts listed, stock value 122. 1 at or below the reorder point: OIL-46.'
  );
  const rows = screen.getAllByRole('row');
  expect(rows[1]).toHaveTextContent('OIL-46 Hydraulic oil (Store A)12 litre');
  expect(rows[1]).toHaveTextContent('Reorder 60');
  expect(rows[2]).toHaveTextContent('In stock');
  expect(rows[3]).toHaveTextContent('Inactive');
});

it('counts parts covered by open purchase orders apart from those to reorder', () => {
  view([
    // 12 on hand and 6 on order is still at or below the reorder point of 20.
    { ...base, onOrder: 6 },
    {
      ...base,
      id: 'flt',
      sku: 'FLT-10',
      onOrder: 60,
      reorderNeeded: false,
      suggestedOrderQuantity: 0,
    },
    {
      ...parts[1],
      onOrder: 5,
    },
  ]);
  expect(screen.getByRole('note')).toHaveTextContent(
    '1 at or below the reorder point: OIL-46. 1 covered by open purchase orders: FLT-10.'
  );
  const rows = screen.getAllByRole('row');
  expect(rows[1]).toHaveTextContent('Reorder 60, 6 on order');
  expect(rows[2]).toHaveTextContent('60 on order');
  expect(rows[3]).toHaveTextContent('5 on order');
  cleanup();
  view([
    { ...base, reorderNeeded: false, suggestedOrderQuantity: 0, onOrder: 60 },
  ]);
  expect(screen.getByRole('note')).toHaveTextContent(
    'Nothing needs reordering. 1 covered by open purchase orders: OIL-46.'
  );
});

it('adds a part with only the fields entered', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  view([]);
  expect(screen.getByText('No spare parts yet.')).toBeInTheDocument();
  expect(screen.getByRole('note')).toHaveTextContent(
    'Nothing needs reordering.'
  );
  fill('SKU', 'FLT-10');
  fill('Part name', 'Air filter');
  fill('Unit cost', '12.5');
  fill('Reorder point', '4');
  fireEvent.click(screen.getByRole('button', { name: 'Add part' }));
  await waitFor(() => expect(messages).toEqual(['Part added.']));
  expect(
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body))
  ).toEqual({
    sku: 'FLT-10',
    name: 'Air filter',
    unitCost: 12.5,
    reorderPoint: 4,
  });
});

it('records receipts with an optional cost and adjustments with a reason', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  view();
  fill('Stock part', 'oil');
  fill('Movement quantity', '60');
  fill('Received unit cost', '3.2');
  fill('Reference', 'PO-77');
  fireEvent.click(screen.getByRole('button', { name: 'Record movement' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/parts/oil/transactions', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'receive',
        quantity: 60,
        unitCost: 3.2,
        note: 'PO-77',
      }),
    })
  );
  fill('Movement', 'adjust');
  expect(screen.queryByLabelText('Received unit cost')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Reason (required)')).toBeRequired();
  fill('Stock part', 'brg');
  fill('Movement quantity', '-2');
  fill('Reason (required)', 'Damaged');
  fireEvent.click(screen.getByRole('button', { name: 'Record movement' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/parts/brg/transactions', {
      method: 'POST',
      body: JSON.stringify({ kind: 'adjust', quantity: -2, note: 'Damaged' }),
    })
  );
  expect(messages).toEqual([
    'Stock movement recorded.',
    'Stock movement recorded.',
  ]);
});

it('toggles part activity with the current version', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  view();
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate BRG-6204' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reactivate OLD-1' }));
  await waitFor(() =>
    expect(messages).toEqual(['Part deactivated.', 'Part reactivated.'])
  );
  expect(apiRequest).toHaveBeenCalledWith('/parts/brg', {
    method: 'PATCH',
    body: JSON.stringify({ active: false, version: 2 }),
  });
  expect(apiRequest).toHaveBeenCalledWith('/parts/old', {
    method: 'PATCH',
    body: JSON.stringify({ active: true, version: 4 }),
  });
});
