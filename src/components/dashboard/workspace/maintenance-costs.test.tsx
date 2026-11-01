import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MaintenanceCostsSection } from './maintenance-costs';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, MaintenanceCostReport } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const totals = { partsCost: 24, laborHours: 3, laborCost: 130, totalCost: 154 };
const report: MaintenanceCostReport = {
  since: '2026-08-01T00:00:00.000Z',
  until: '2026-11-01T00:00:00.000Z',
  assetId: null,
  totals,
  byAsset: [
    {
      assetId: 'pump',
      name: 'Pump',
      partsCost: 20,
      laborHours: 2,
      laborCost: 100,
      totalCost: 120,
    },
    {
      assetId: null,
      name: 'No specific asset',
      partsCost: 0,
      laborHours: 1,
      laborCost: 30,
      totalCost: 30,
    },
  ],
  byType: [
    { maintenanceType: 'corrective', ...totals, totalCost: 120 },
    { maintenanceType: 'unclassified', ...totals, totalCost: 30 },
    { maintenanceType: 'custom', ...totals, totalCost: 4 },
  ],
};
const assets = [{ id: 'pump', name: 'Pump' }] as Asset[];
it('requests the chosen window and scope and shows totals, types and assets', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report as never);
  render(<MaintenanceCostsSection assets={assets} />);
  fireEvent.change(screen.getByLabelText('Cost window'), {
    target: { value: '30' },
  });
  fireEvent.change(screen.getByLabelText('Cost scope'), {
    target: { value: 'pump' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Calculate cost' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Total 154: parts 24, labor 130 for 3 hours.'
  );
  const url = new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
  );
  expect(url.pathname).toBe('/maintenance-costs');
  expect(url.searchParams.get('assetId')).toBe('pump');
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(30 * 86400000);
  expect(screen.getByText(/By type:/)).toHaveTextContent(
    'Corrective 120; Unclassified 30; custom 4.'
  );
  expect(screen.getByRole('table')).toHaveTextContent('No specific asset');
});
it('explains empty windows, errors and superseded requests', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...report,
    byAsset: [],
    byType: [],
  } as never);
  render(<MaintenanceCostsSection assets={assets} />);
  fireEvent.click(screen.getByRole('button', { name: 'Calculate cost' }));
  expect(
    await screen.findByText('No parts or labor were booked in this window.')
  ).toBeInTheDocument();
  expect(screen.queryByText(/By type:/)).toBeNull();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose an ordered time range.', 400)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate cost' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose an ordered time range.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  fireEvent.click(screen.getByRole('button', { name: 'Calculate cost' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Costs could not be loaded.'
  );
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate cost' }));
  fireEvent.change(screen.getByLabelText('Cost window'), {
    target: { value: '365' },
  });
  await act(async () => finish(report as never));
  expect(screen.queryByRole('status')).toBeNull();
});
