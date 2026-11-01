import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { FailureReportPanel } from './failure-report';
import { FailureParetoSection } from './failure-pareto';
import { apiRequest } from '@/lib/api-client';
import type { Asset, FailureCode, WorkOrder } from '@/server/operations';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const codes: FailureCode[] = [
  {
    id: null,
    kind: 'problem',
    code: 'LEAK',
    label: 'Leak',
    active: true,
    standard: true,
  },
  {
    id: 'old',
    kind: 'problem',
    code: 'OLDMODE',
    label: 'Retired',
    active: false,
    standard: false,
  },
  {
    id: null,
    kind: 'cause',
    code: 'WEAR',
    label: 'Wear',
    active: true,
    standard: true,
  },
  {
    id: null,
    kind: 'remedy',
    code: 'REPLACE',
    label: 'Replace',
    active: true,
    standard: true,
  },
];
const order = {
  id: 'order-1',
  title: 'Seal leak',
  version: 4,
  failure: {
    problemCode: 'OLDMODE',
    causeCode: null,
    remedyCode: null,
    downtimeMinutes: null,
  },
} as unknown as WorkOrder;
const perform = async (run: () => Promise<unknown>) => {
  await run();
};

it('records problem, cause, remedy and downtime, keeping a retired code visible', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <FailureReportPanel
      order={order}
      codes={codes}
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(/Failure report for Seal leak \(OLDMODE\)/)
  ).toBeInTheDocument();
  const problem = screen.getByLabelText('Problem') as HTMLSelectElement;
  // The retired code stays selectable because this order already uses it.
  expect(Array.from(problem.options).map((option) => option.value)).toEqual([
    '',
    'LEAK',
    'OLDMODE',
  ]);
  fireEvent.change(problem, { target: { value: 'LEAK' } });
  fireEvent.change(screen.getByLabelText('Cause'), {
    target: { value: 'WEAR' },
  });
  fireEvent.change(screen.getByLabelText('Downtime (minutes)'), {
    target: { value: '45' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save failure report' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/work-orders/order-1', {
      method: 'PATCH',
      body: JSON.stringify({
        problemCode: 'LEAK',
        causeCode: 'WEAR',
        remedyCode: null,
        downtimeMinutes: 45,
        version: 4,
      }),
    })
  );
});

it('ranks failures and warns when too few are coded', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    by: 'asset',
    window: { since: '', until: '' },
    totals: { failures: 5, downtimeMinutes: 210, cost: 150, codedPercent: 60 },
    vitalFew: 1,
    rows: [
      {
        key: 'a1',
        label: 'Pump 1',
        failures: 4,
        downtimeMinutes: 90,
        cost: 150,
        share: 80,
        cumulativeShare: 80,
      },
      {
        key: null,
        label: 'No asset',
        failures: 1,
        downtimeMinutes: 120,
        cost: 0,
        share: 20,
        cumulativeShare: 100,
      },
    ],
    truncated: false,
  });
  render(
    <FailureParetoSection assets={[{ id: 'a1', name: 'Pump 1' } as Asset]} />
  );
  fireEvent.change(screen.getByLabelText('Group failures by'), {
    target: { value: 'asset' },
  });
  fireEvent.change(screen.getByLabelText('Pareto asset'), {
    target: { value: 'a1' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Rank failures' }));
  expect(await screen.findByRole('table')).toHaveTextContent('Pump 1');
  const url = String(vi.mocked(apiRequest).mock.calls[0][0]);
  expect(url).toContain('by=asset');
  expect(url).toContain('assetId=a1');
  expect(
    screen.getByText(/1 group\(s\) cause 80% of failures/)
  ).toBeInTheDocument();
  expect(screen.getByRole('note')).toHaveTextContent('Fewer than 80%');
  expect(screen.getByRole('table')).toHaveTextContent('80% (cumulative 80%)');
});

it('reports load errors', async () => {
  vi.mocked(apiRequest).mockRejectedValue(
    new Error('Choose an ordered time range.')
  );
  render(<FailureParetoSection assets={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Rank failures' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'ordered time range'
  );
});
