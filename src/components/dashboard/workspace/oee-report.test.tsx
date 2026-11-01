import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OeeReportSection } from './oee-report';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, OeeReport } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const figures = {
  plannedMinutes: 1200,
  runMinutes: 1110,
  fullyProductiveMinutes: 982.5,
  totalCount: 1590,
  goodCount: 1545,
  availabilityPercent: 92.5,
  performancePercent: 90.99,
  qualityPercent: 97.28,
  oeePercent: 81.88,
  losses: {
    availabilityMinutes: 90,
    performanceMinutes: 100,
    qualityMinutes: 27.5,
  },
};
const report: OeeReport = {
  since: '2026-10-01T00:00:00.000Z',
  until: '2026-10-31T00:00:00.000Z',
  assetId: null,
  runCount: 3,
  overall: figures,
  downtime: [
    {
      reason: 'Changeover',
      minutes: 50,
      percent: 55.56,
      cumulativePercent: 55.56,
    },
    { reason: 'Jam', minutes: 40, percent: 44.44, cumulativePercent: 100 },
  ],
  assets: [
    {
      ...figures,
      assetId: 'press',
      name: 'Press',
      runCount: 2,
      oeePercent: 72.57,
    },
    {
      ...figures,
      assetId: 'lathe',
      name: 'Lathe',
      runCount: 1,
      oeePercent: null,
    },
  ],
  daily: [],
};
const assets = [{ id: 'press', name: 'Press' }] as Asset[];
it('requests the window and scope and presents OEE, losses and Pareto', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report as never);
  render(<OeeReportSection assets={assets} />);
  fireEvent.change(screen.getByLabelText('OEE window'), {
    target: { value: '7' },
  });
  fireEvent.change(screen.getByLabelText('OEE scope'), {
    target: { value: 'press' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    '3 runs: 1,545 good of 1,590 units in 1,200 min planned.'
  );
  const url = new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
  );
  expect(url.pathname).toBe('/oee');
  expect(url.searchParams.get('assetId')).toBe('press');
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(7 * 86400000);
  expect(
    screen.getByText('OEE', { selector: 'p' }).parentElement
  ).toHaveTextContent('81.88%');
  expect(screen.getByText(/Lost time: 90 min stopped/)).toHaveTextContent(
    '982.5 min fully productive'
  );
  const tables = screen.getAllByRole('table');
  expect(tables[0]).toHaveTextContent('Changeover');
  expect(tables[1]).toHaveTextContent('Lathe');
  expect(tables[1]).toHaveTextContent('N/A');
});
it('explains empty windows and errors and ignores superseded responses', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...report,
    runCount: 1,
    downtime: [],
    assets: [],
  } as never);
  render(<OeeReportSection assets={assets} />);
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  expect(await screen.findByRole('status')).toHaveTextContent('1 run:');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...report,
    runCount: 0,
    assets: [],
    downtime: [],
  } as never);
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  expect(
    await screen.findByText('No production runs started in this window.')
  ).toBeInTheDocument();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose an ordered time range.', 400)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose an ordered time range.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'OEE could not be loaded.'
  );
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate OEE' }));
  fireEvent.change(screen.getByLabelText('OEE window'), {
    target: { value: '90' },
  });
  await act(async () => finish(report as never));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
