import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Scorecard } from './scorecard';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import { scorecardMetrics, type MetricKey } from '@/lib/scorecard';
import type {
  MaintenanceScorecard,
  ScorecardMetric,
} from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T12:00:00.000Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function metric(
  key: MetricKey,
  values: Partial<ScorecardMetric> = {}
): ScorecardMetric {
  const definition = scorecardMetrics[key];
  return {
    key,
    name: definition.name,
    group: definition.group,
    unit: definition.unit,
    reference: definition.reference,
    definition: definition.definition,
    target: definition.target,
    value: null,
    previous: null,
    change: null,
    trend: null,
    improving: null,
    status: 'no-data',
    note: null,
    facts: [],
    ...values,
  };
}
const values: Partial<Record<MetricKey, Partial<ScorecardMetric>>> = {
  plannedWork: {
    value: 60,
    previous: 72.5,
    change: -12.5,
    trend: 'down',
    improving: false,
    status: 'off-target',
    facts: [
      {
        key: 'plannedHours',
        label: 'Planned labor hours',
        unit: 'hours',
        current: 9,
        previous: 14.5,
      },
    ],
  },
  backlogWeeks: {
    value: 3.1,
    previous: 3.1,
    change: 0,
    trend: 'flat',
    status: 'on-target',
  },
  responseTime: {
    value: 3.5,
    previous: 5,
    change: -1.5,
    trend: 'down',
    improving: true,
    status: 'watch',
  },
  mttr: {
    value: 4,
    previous: 5,
    change: -1,
    trend: 'down',
    improving: true,
    status: 'on-target',
  },
  mtbf: {
    value: 300,
    previous: 400,
    change: -100,
    trend: 'down',
    improving: false,
    status: 'off-target',
  },
  maintenanceCost: {
    value: 1200.5,
    previous: 1000,
    change: 200.5,
    trend: 'up',
    status: 'watch',
  },
  oee: { note: 'No production run started in this period.' },
};
const card: MaintenanceScorecard = {
  period: 'month',
  current: {
    label: 'October 2026',
    since: '2026-10-01T00:00:00.000Z',
    until: '2026-10-31T23:59:59.999Z',
    periodEnd: '2026-11-01T00:00:00.000Z',
    partial: false,
  },
  previous: {
    label: 'September 2026',
    since: '2026-09-01T00:00:00.000Z',
    until: '2026-09-30T23:59:59.999Z',
    periodEnd: '2026-10-01T00:00:00.000Z',
    partial: false,
  },
  summary: { onTarget: 2, watch: 2, offTarget: 2, noData: 8 },
  metrics: (Object.keys(scorecardMetrics) as MetricKey[]).map((key) =>
    metric(key, values[key])
  ),
  costs: {
    byType: [
      { maintenanceType: 'corrective', current: 1000, previous: 400 },
      { maintenanceType: 'other', current: 200.5, previous: 600 },
    ],
    byAsset: [
      { assetId: 'pump', name: 'Pump', current: 1000, previous: 400 },
      {
        assetId: null,
        name: 'No specific asset',
        current: 200.5,
        previous: 600,
      },
    ],
    assets: 4,
  },
  generatedAt: '2026-11-10T12:00:00.000Z',
};
const requested = (call = 0) =>
  new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[call][0])
  );
/** The text of a metric's row of figures and the row explaining it. */
const row = (name: string) => {
  const figures = screen.getByRole('rowheader', { name }).parentElement!;
  return figures.textContent! + ' | ' + figures.nextElementSibling!.textContent;
};

it('shows each metric by group with its value, trend, target and status', async () => {
  vi.mocked(apiRequest).mockResolvedValue(card as never);
  render(<Scorecard />);
  expect(await screen.findByRole('status')).toHaveTextContent(
    'October 2026 compared with September 2026. 2 on target, 2 to watch, 2 off target and 8 without data.'
  );
  expect(requested().pathname).toBe('/reports/scorecard');
  expect(requested().searchParams.get('period')).toBe('month');
  expect(requested().searchParams.get('at')).toBe('2026-11-01T00:00:00.000Z');
  expect(
    screen.getAllByRole('heading', { level: 3 }).map((item) => item.textContent)
  ).toEqual([
    'Work management',
    'Equipment reliability',
    'Maintenance cost',
    'Stores',
  ]);
  expect(row('Planned work')).toBe(
    'Planned work60%72.5%Down 12.5 points, worse85% or moreOff target | ' +
      scorecardMetrics.plannedWork.definition +
      ' Follows SMRP planned work. Target: Commonly cited best-practice level; set your own.' +
      'Planned labor hours: 9 h (previous 14.5 h).'
  );
  expect(row('Backlog')).toContain('3.1 weeks3.1 weeksFlat2 weeks to 4 weeks');
  expect(row('Response time')).toContain(
    '3.5 h5 hDown 1.5 h, better90% within their service-level target or moreWatch'
  );
  expect(row('Mean time to repair')).toContain(
    'Down 1 h, betterNo more than 5% above the previous period'
  );
  expect(row('Mean time between failures')).toContain(
    'No more than 5% below the previous period'
  );
  expect(row('Maintenance cost')).toContain(
    'Up 200.5Within 10% of the previous periodWatch'
  );
  expect(row('Backlog age')).toContain('28 days or less');
  expect(row('Inventory turns')).toContain('2 a year or more');
  expect(row('Overall equipment effectiveness')).toContain(
    'No dataNo dataNo comparison85% or moreNo data'
  );
  expect(row('Overall equipment effectiveness')).toContain(
    'No production run started in this period.'
  );
});

it('breaks maintenance cost down by type and asset', async () => {
  vi.mocked(apiRequest).mockResolvedValue(card as never);
  render(<Scorecard />);
  const types = await screen.findByRole('table', {
    name: 'Cost by maintenance type',
  });
  expect(within(types).getAllByRole('row')[1]).toHaveTextContent(
    'Corrective1,000400'
  );
  expect(within(types).getAllByRole('row')[2]).toHaveTextContent('other');
  const assets = screen.getByRole('table', {
    name: 'Cost by asset, highest first',
  });
  expect(assets).toHaveTextContent('No specific asset');
  expect(
    screen.getByText('2 more with smaller costs are not listed.')
  ).toBeInTheDocument();
});

it('describes a running period and leaves out an empty cost breakdown', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    ...card,
    current: { ...card.current, label: 'November 2026', partial: true },
    previous: { ...card.previous, label: 'October 2026', partial: true },
    costs: { byType: [], byAsset: [], assets: 0 },
  } as never);
  render(<Scorecard />);
  expect(await screen.findByRole('status')).toHaveTextContent(
    'November 2026 to date, compared with the same days of October 2026.'
  );
  expect(screen.queryByRole('table', { name: /Cost by/ })).toBeNull();
});

it('requests the chosen period length and period, and prints', async () => {
  vi.mocked(apiRequest).mockResolvedValue(card as never);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<Scorecard />);
  await screen.findByRole('status');
  const choices = screen.getByLabelText('Reporting period');
  expect(within(choices).getAllByRole('option')).toHaveLength(12);
  fireEvent.change(choices, { target: { value: '2026-10-01T00:00:00.000Z' } });
  await screen.findByRole('status');
  expect(requested(1).searchParams.get('at')).toBe('2026-10-01T00:00:00.000Z');
  fireEvent.change(screen.getByLabelText('Period length'), {
    target: { value: 'quarter' },
  });
  await screen.findByRole('status');
  expect(requested(2).searchParams.get('period')).toBe('quarter');
  expect(requested(2).searchParams.get('at')).toBe('2026-10-01T00:00:00.000Z');
  expect(
    within(screen.getByLabelText('Reporting period'))
      .getAllByRole('option')
      .map((option) => option.textContent)
      .slice(0, 2)
  ).toEqual(['Q4 2026', 'Q3 2026']);
  fireEvent.click(screen.getByRole('button', { name: 'Print scorecard' }));
  expect(print).toHaveBeenCalledOnce();
});

it('explains errors, asks signed-out visitors to sign in and ignores superseded answers', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('That period has not started yet.', 400)
  );
  render(<Scorecard />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'That period has not started yet.'
  );
  // Nothing to print until a scorecard is shown.
  expect(
    screen.getByRole('button', { name: 'Print scorecard' })
  ).toBeDisabled();
  let finish!: (value: never) => void;
  vi.mocked(apiRequest)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockRejectedValueOnce('offline');
  fireEvent.change(screen.getByLabelText('Reporting period'), {
    target: { value: '2026-09-01T00:00:00.000Z' },
  });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByLabelText('Reporting period'), {
    target: { value: '2026-08-01T00:00:00.000Z' },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The scorecard could not be loaded.'
  );
  await act(async () => finish(card as never));
  expect(screen.queryByRole('status')).toBeNull();
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Sign in to access this resource.', 401)
  );
  render(<Scorecard />);
  expect(
    await screen.findByRole('link', {
      name: 'Sign in to see your maintenance scorecard',
    })
  ).toHaveAttribute('href', '/dashboard/account');
  expect(screen.queryByLabelText('Period length')).toBeNull();
});
