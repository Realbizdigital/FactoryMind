import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReliabilitySection } from './reliability';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, ReliabilityReport } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const asset = { id: 'pump', name: 'Pump A' } as Asset;
const report: ReliabilityReport = {
  since: '2026-01-01T00:00:00.000Z',
  until: '2026-04-01T00:00:00.000Z',
  assetId: null,
  corrective: {
    failures: 3,
    repairsCompleted: 2,
    mttrHours: 2,
    medianRepairHours: 2,
    mtbfHours: 6.67,
    availabilityPercent: 76.92,
  },
  preventive: {
    completed: 3,
    completedWithDeadline: 2,
    onTime: 1,
    compliancePercent: 50,
  },
  plannedWorkPercent: 60,
  meanResponseHours: 0.5,
  backlog: { active: 1, averageAgeHours: 1, oldestAgeHours: 1 },
  unclassifiedCompleted: 1,
  assets: [
    {
      assetId: 'pump',
      name: 'Pump A',
      observedHours: 10,
      failures: 3,
      mtbfHours: 3.33,
      mttrHours: null,
      availabilityPercent: null,
    },
  ],
};
const card = (label: string) => screen.getByText(label).parentElement;
it('requests the chosen window and scope and presents indicators', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report as never);
  render(<ReliabilitySection assets={[asset]} />);
  fireEvent.change(screen.getByLabelText('Reliability window'), {
    target: { value: '30' },
  });
  fireEvent.change(screen.getByLabelText('Reliability scope'), {
    target: { value: 'pump' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate reliability' })
  );
  expect(await screen.findByRole('table')).toHaveTextContent('Pump A');
  const url = new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
  );
  expect(url.pathname).toBe('/reliability');
  expect(url.searchParams.get('assetId')).toBe('pump');
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(30 * 86400000);
  expect(card('Mean time to repair')).toHaveTextContent('2 h');
  expect(card('Estimated availability')).toHaveTextContent('76.92%');
  expect(card('Preventive on-time completion')).toHaveTextContent('50%');
  expect(screen.getByRole('table')).toHaveTextContent('N/A');
  expect(screen.getByText(/1 completed work order has no/)).toBeInTheDocument();
});
it('handles empty reports, plural notes and failures', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...report,
    corrective: { ...report.corrective, mttrHours: null },
    unclassifiedCompleted: 2,
    assets: [],
  } as never);
  render(<ReliabilitySection assets={[]} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate reliability' })
  );
  expect(
    await screen.findByText(/2 completed work orders have no/)
  ).toBeInTheDocument();
  expect(card('Mean time to repair')).toHaveTextContent('N/A');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose an ordered time range.', 400)
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate reliability' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose an ordered time range.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate reliability' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Reliability could not be loaded.'
  );
});
it('ignores a response after the window changes', async () => {
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(<ReliabilitySection assets={[asset]} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Calculate reliability' })
  );
  fireEvent.change(screen.getByLabelText('Reliability window'), {
    target: { value: '365' },
  });
  await act(async () => finish(report as never));
  expect(screen.queryByText('Mean time to repair')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Calculate reliability' })
  ).toBeEnabled();
});
