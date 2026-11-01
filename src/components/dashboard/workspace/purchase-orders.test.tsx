import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PurchaseOrdersSection } from './purchase-orders';
import { apiRequest } from '@/lib/api-client';
import type {
  Part,
  PurchaseOrder,
  PurchaseOrderDetail,
} from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const stamp = '2026-11-01T08:00:00.000Z';
const header = (overrides: Partial<PurchaseOrder> = {}): PurchaseOrder => ({
  id: 'po1',
  number: 'PO-000001',
  supplier: 'Acme Bearings',
  supplierReference: '',
  supplierEmail: null,
  status: 'draft',
  expectedAt: null,
  note: '',
  orderedAt: null,
  closedAt: null,
  lineCount: 2,
  totalCost: 208,
  receivedCost: 0,
  version: 3,
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});
const bearing = {
  id: 'l1',
  partId: 'brg',
  sku: 'BRG-6204',
  name: 'Bearing',
  unit: 'each',
  position: 1,
  quantity: 20,
  unitCost: 4,
  receivedQuantity: 0,
  outstandingQuantity: 20,
  lineCost: 80,
};
const oil = {
  ...bearing,
  id: 'l2',
  partId: 'oil',
  sku: 'OIL-46',
  name: 'Hydraulic oil',
  unit: 'litre',
  position: 2,
  quantity: 40,
  unitCost: 3.2,
  outstandingQuantity: 40,
  lineCost: 128,
};
const detail = (
  overrides: Partial<PurchaseOrderDetail> = {}
): PurchaseOrderDetail => ({
  ...header(),
  lines: [bearing, oil],
  ...overrides,
});
const parts = [
  { id: 'brg', sku: 'BRG-6204', name: 'Bearing', active: true },
  { id: 'oil', sku: 'OIL-46', name: 'Hydraulic oil', active: true },
  { id: 'flt', sku: 'FLT-10', name: 'Air filter', active: true },
  { id: 'old', sku: 'OLD-1', name: 'Retired seal', active: false },
] as Part[];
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
function view(orders: PurchaseOrder[]) {
  messages.length = 0;
  errors.length = 0;
  return render(
    <PurchaseOrdersSection
      orders={orders}
      parts={parts}
      busy={false}
      perform={perform}
    />
  );
}
/** Open the order's panel, which loads its lines. */
function open(container: HTMLElement, index = 0) {
  container.querySelectorAll('details')[index].open = true;
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sentBody = (call: number) =>
  JSON.parse(String(vi.mocked(apiRequest).mock.calls[call][1]?.body));

it('lists orders with status and totals and drafts one from the reorder suggestions', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({
      ...detail({ number: 'PO-000004', lineCount: 3 }),
      skipped: [],
    } as never)
    .mockResolvedValueOnce({
      ...detail({ number: 'PO-000005', lineCount: 1 }),
      skipped: [
        {
          partId: 'p9',
          sku: 'SEAL-1',
          purchaseOrderId: 'po4',
          purchaseOrderNumber: 'PO-000004',
        },
      ],
    } as never);
  view([
    header(),
    header({
      id: 'po2',
      number: 'PO-000002',
      supplier: 'Bolt & Co',
      status: 'partially_received',
      lineCount: 1,
      totalCost: 120,
      receivedCost: 50,
      expectedAt: '2026-11-15T00:00:00.000Z',
    }),
    header({
      id: 'po3',
      number: 'PO-000003',
      status: 'received',
      lineCount: 1,
      totalCost: 30,
      receivedCost: 30,
      expectedAt: '2026-10-30T00:00:00.000Z',
      closedAt: stamp,
    }),
  ]);
  expect(
    screen.getByText('PO-000001 from Acme Bearings: Draft, 2 lines, total 208')
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'PO-000002 from Bolt & Co: Partly received, 1 line, total 120, received 50, expected 2026-11-15'
    )
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'PO-000003 from Acme Bearings: Received, 1 line, total 30, received 30'
    )
  ).toBeInTheDocument();
  fill('Supplier for the reorder draft', 'Acme Industrial');
  fireEvent.click(
    screen.getByRole('button', { name: 'Draft order from reorder suggestions' })
  );
  await waitFor(() =>
    expect(messages).toEqual([
      'Drafted PO-000004 with 3 lines from the reorder suggestions.',
    ])
  );
  expect(apiRequest).toHaveBeenCalledWith('/purchase-orders/from-reorder', {
    method: 'POST',
    body: JSON.stringify({ supplier: 'Acme Industrial' }),
  });
  expect(screen.getByLabelText('Supplier for the reorder draft')).toHaveValue(
    ''
  );
  // A second planner's draft leaves out what the first one already lists.
  fill('Supplier for the reorder draft', 'Seal House');
  fireEvent.click(
    screen.getByRole('button', { name: 'Draft order from reorder suggestions' })
  );
  await waitFor(() =>
    expect(messages.at(-1)).toBe(
      'Drafted PO-000005 with 1 line from the reorder suggestions. Left out, already on a draft: SEAL-1 (PO-000004).'
    )
  );
  cleanup();
  view([]);
  expect(screen.getByText('No purchase orders yet.')).toBeInTheDocument();
});

it('edits a draft, adds a part and places the order', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (!init) return detail() as never;
    const body = JSON.parse(String(init.body));
    return (
      body.status === 'ordered'
        ? detail({ status: 'ordered', orderedAt: stamp, version: 5 })
        : detail({ version: 4, note: 'Dock 2' })
    ) as never;
  });
  const { container } = view([header()]);
  open(container);
  const quantity = await screen.findByLabelText(
    'Quantity of BRG-6204 on PO-000001'
  );
  expect(quantity).toHaveValue(20);
  expect(apiRequest).toHaveBeenCalledWith('/purchase-orders/po1');
  expect(screen.getByLabelText('Unit cost of OIL-46 on PO-000001')).toHaveValue(
    3.2
  );
  expect(
    Array.from(
      (screen.getByLabelText('Part to add to PO-000001') as HTMLSelectElement)
        .options
    ).map((option) => option.text)
  ).toEqual(['No part', 'FLT-10 - Air filter']);
  expect(screen.getByLabelText('Quantity to add to PO-000001')).toBeDisabled();
  fireEvent.change(quantity, { target: { value: '25' } });
  fireEvent.click(screen.getByLabelText('Remove OIL-46 from PO-000001'));
  fill('Supplier reference on PO-000001', 'Q-881');
  fill('Supplier email on PO-000001', 'orders@acme.example');
  fill('Expected delivery for PO-000001', '2026-11-20');
  fill('Note on PO-000001', 'Dock 2');
  fill('Part to add to PO-000001', 'flt');
  expect(screen.getByLabelText('Quantity to add to PO-000001')).toBeRequired();
  fill('Quantity to add to PO-000001', '6');
  fireEvent.click(screen.getByRole('button', { name: 'Save draft PO-000001' }));
  await waitFor(() => expect(messages).toEqual(['PO-000001 saved.']));
  expect(vi.mocked(apiRequest).mock.calls[1][0]).toBe('/purchase-orders/po1');
  expect(vi.mocked(apiRequest).mock.calls[1][1]?.method).toBe('PATCH');
  expect(sentBody(1)).toEqual({
    supplier: 'Acme Bearings',
    supplierReference: 'Q-881',
    supplierEmail: 'orders@acme.example',
    expectedAt: '2026-11-20T00:00:00.000Z',
    note: 'Dock 2',
    lines: [
      { partId: 'brg', quantity: 25, unitCost: 4 },
      { partId: 'flt', quantity: 6 },
    ],
    version: 3,
  });
  // The saved draft comes back with a new version and fresh form values.
  expect(screen.getByLabelText('Note on PO-000001')).toHaveValue('Dock 2');
  fireEvent.click(
    screen.getByRole('button', { name: 'Place order PO-000001' })
  );
  await waitFor(() =>
    expect(messages.at(-1)).toBe('PO-000001 placed with Acme Bearings.')
  );
  expect(sentBody(2)).toMatchObject({
    supplierEmail: null,
    expectedAt: null,
    status: 'ordered',
    version: 4,
    lines: [
      { partId: 'brg', quantity: 20, unitCost: 4 },
      { partId: 'oil', quantity: 40, unitCost: 3.2 },
    ],
  });
  expect(
    await screen.findByLabelText('Receive BRG-6204 on PO-000001')
  ).toHaveValue(20);
});

it('does not place a draft whose form is invalid', async () => {
  vi.mocked(apiRequest).mockResolvedValue(detail() as never);
  const { container } = view([header()]);
  open(container);
  fireEvent.change(
    await screen.findByLabelText('Quantity of BRG-6204 on PO-000001'),
    { target: { value: '' } }
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Place order PO-000001' })
  );
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(messages).toEqual([]);
});

it('receives quantities per line and refuses an empty receipt', async () => {
  const partial = detail({
    id: 'po2',
    number: 'PO-000002',
    status: 'partially_received',
    orderedAt: stamp,
    receivedCost: 128,
    lines: [bearing, { ...oil, receivedQuantity: 40, outstandingQuantity: 0 }],
  });
  const replies = [
    partial,
    {
      ...partial,
      version: 4,
      lines: [
        { ...bearing, receivedQuantity: 5, outstandingQuantity: 15 },
        partial.lines[1],
      ],
    },
    {
      ...partial,
      status: 'received' as const,
      closedAt: '2026-11-02T09:00:00.000Z',
      version: 5,
      lines: [
        { ...bearing, receivedQuantity: 20, outstandingQuantity: 0 },
        partial.lines[1],
      ],
    },
  ];
  vi.mocked(apiRequest).mockImplementation(
    async () => replies.shift() as never
  );
  const { container } = view([header({ id: 'po2', number: 'PO-000002' })]);
  open(container);
  const receive = await screen.findByLabelText('Receive BRG-6204 on PO-000002');
  expect(receive).toHaveValue(20);
  expect(
    screen.queryByLabelText('Receive OIL-46 on PO-000002')
  ).not.toBeInTheDocument();
  expect(screen.getByText(/OIL-46/).closest('li')).toHaveTextContent(
    'OIL-46 Hydraulic oil: ordered 40 litre at 3.2, received 40. Complete.'
  );
  expect(
    screen.getByText(
      'Cancelling keeps what was received in stock and closes the rest.'
    )
  ).toBeInTheDocument();
  fireEvent.change(receive, { target: { value: '5' } });
  fill('Receipt note for PO-000002', 'DN-1');
  fireEvent.click(
    screen.getByRole('button', { name: 'Post receipt for PO-000002' })
  );
  await waitFor(() =>
    expect(messages).toEqual(['Receipt posted to PO-000002; stock updated.'])
  );
  expect(apiRequest).toHaveBeenLastCalledWith('/purchase-orders/po2/receipts', {
    method: 'POST',
    body: JSON.stringify({
      lines: [{ lineId: 'l1', quantity: 5 }],
      note: 'DN-1',
      version: 3,
    }),
  });
  const next = screen.getByLabelText('Receive BRG-6204 on PO-000002');
  expect(next).toHaveValue(15);
  fireEvent.change(next, { target: { value: '0' } });
  fireEvent.click(
    screen.getByRole('button', { name: 'Post receipt for PO-000002' })
  );
  await waitFor(() =>
    expect(errors).toEqual(['Enter a quantity to receive on PO-000002.'])
  );
  expect(apiRequest).toHaveBeenCalledTimes(2);
  fireEvent.change(next, { target: { value: '15' } });
  fireEvent.click(
    screen.getByRole('button', { name: 'Post receipt for PO-000002' })
  );
  await waitFor(() =>
    expect(messages.at(-1)).toBe('PO-000002 received in full; stock updated.')
  );
  // Each receipt is entered against the version it was shown, so a retry cannot repeat it.
  expect(sentBody(2)).toMatchObject({ version: 4 });
  expect(screen.getByText(/Received on/)).toHaveTextContent(
    'Received on 2026-11-02.'
  );
  expect(
    screen.queryByRole('button', { name: 'Cancel PO-000002' })
  ).not.toBeInTheDocument();
});

it('cancels a placed order and then shows it read-only', async () => {
  const placed = detail({ status: 'ordered', orderedAt: stamp });
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(placed as never)
    .mockResolvedValueOnce({
      ...placed,
      status: 'cancelled',
      closedAt: '2026-11-03T10:00:00.000Z',
      version: 4,
      lines: placed.lines.map((line) => ({ ...line, outstandingQuantity: 0 })),
    } as never);
  const { container } = view([header({ status: 'ordered' })]);
  open(container);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Cancel PO-000001' })
  );
  await waitFor(() => expect(messages).toEqual(['PO-000001 cancelled.']));
  expect(apiRequest).toHaveBeenLastCalledWith('/purchase-orders/po1', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'cancelled', version: 3 }),
  });
  expect(screen.getByText(/Cancelled on/)).toHaveTextContent(
    'Cancelled on 2026-11-03.'
  );
  expect(screen.getByText(/BRG-6204/).closest('li')).toHaveTextContent(
    'BRG-6204 Bearing: ordered 20 each at 4, received 0.'
  );
});

it('reports an order that cannot be loaded', async () => {
  vi.mocked(apiRequest)
    .mockRejectedValueOnce(new Error('Resource not found.'))
    .mockRejectedValueOnce('offline');
  const { container } = view([header()]);
  open(container);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Resource not found.'
  );
  const details = container.querySelector('details')!;
  details.open = false;
  await waitFor(() => expect(details.open).toBe(false));
  details.open = true;
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The purchase order could not be loaded.'
    )
  );
});
