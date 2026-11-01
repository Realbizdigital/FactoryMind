import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { WeibullSection } from './weibull';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, FailureCode, WeibullReport } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const assets = [
  { id: 'a1', name: 'Pump A', equipmentType: 'Pump' },
  { id: 'a2', name: 'Pump B', equipmentType: 'Pump' },
  { id: 'a3', name: 'Fan', equipmentType: 'Fan: axial' },
] as Asset[];
const codes = [
  { id: null, kind: 'problem', code: 'LEAK', label: 'Leak', active: true },
  { id: null, kind: 'cause', code: 'WEAR', label: 'Wear', active: true },
] as FailureCode[];
const fitted: WeibullReport = {
  scope: { assetId: 'a1', equipmentType: null, problemCode: 'LEAK', assets: 1 },
  window: {
    since: '2021-11-01T00:00:00.000Z',
    until: '2026-11-01T00:00:00.000Z',
  },
  data: {
    failures: 6,
    suspensions: 2,
    excluded: 0,
    ordersRead: 7,
    truncated: false,
  },
  status: 'fitted',
  regression: { beta: 2.41, eta: 812.5, rSquared: 0.9731 },
  likelihood: { beta: 2.9, eta: 790.2, logLikelihood: -40.1 },
  headline: { method: 'median-rank-regression', beta: 2.41, eta: 812.5 },
  derived: {
    mttfHours: 720.4,
    b10Hours: 320.1,
    survival: [
      { hours: 168, percent: 97.8 },
      { hours: 720, percent: 46.1 },
    ],
  },
  pattern: 'wear-out',
  interpretation: 'β 2.41 is above 1: the failure rate rises with age.',
  interval: {
    recommended: true,
    reason: null,
    hours: 340.2,
    days: 14.18,
    costRate: 0.6123,
    runToFailureCostRate: 1.388,
    savingPercent: 55.9,
  },
  plot: {
    points: [
      { hours: 210, unreliability: 0.1094 },
      { hours: 455, unreliability: 0.2656 },
      { hours: 640, unreliability: 0.4219 },
      { hours: 780, unreliability: 0.5781 },
      { hours: 990, unreliability: 0.7344 },
      { hours: 1300, unreliability: 0.8906 },
    ],
    truncated: false,
  },
};
const insufficient: WeibullReport = {
  ...fitted,
  scope: { ...fitted.scope, problemCode: null },
  data: { ...fitted.data, failures: 2 },
  status: 'insufficient-data',
  regression: null,
  likelihood: null,
  headline: null,
  derived: null,
  pattern: null,
  interpretation:
    '2 failures with a measurable life found; a Weibull fit needs at least 3.',
  interval: null,
  plot: { points: [], truncated: false },
};
function setup() {
  const messages: string[] = [];
  const perform = vi.fn(
    async (
      run: () => Promise<unknown>,
      success: string | ((result: unknown) => string)
    ) => {
      await run();
      messages.push(String(success));
    }
  );
  render(
    <WeibullSection
      assets={assets}
      failureCodes={codes}
      busy={false}
      perform={perform}
    />
  );
  return { messages, perform };
}
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const analyse = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Analyse life data' }));
const requested = (call = 0) =>
  new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[call][0])
  );
const card = (label: string) => screen.getByText(label).parentElement;

it('analyses one asset, explains the fit and schedules the cheapest interval', async () => {
  vi.mocked(apiRequest).mockResolvedValue(fitted as never);
  const { messages } = setup();
  expect(
    screen.getByRole('button', { name: 'Analyse life data' })
  ).toBeDisabled();
  expect(
    Array.from(
      (screen.getByLabelText('Weibull failure mode') as HTMLSelectElement)
        .options
    ).map((option) => option.text)
  ).toEqual(['All failures', 'LEAK - Leak']);
  choose('Weibull scope', 'asset:a1');
  choose('Weibull failure mode', 'LEAK');
  choose('Weibull window', '5');
  choose('Planned replacement cost (optional)', '100');
  choose('Cost of a failure (optional)', '1000');
  analyse();
  expect(await screen.findByText('Failure pattern')).toBeInTheDocument();
  const url = requested();
  expect(url.pathname).toBe('/reliability/weibull');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    assetId: 'a1',
    problemCode: 'LEAK',
    preventiveCost: '100',
    correctiveCost: '1000',
  });
  expect(url.searchParams.has('equipmentType')).toBe(false);
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(5 * 365.25 * 86400000);
  expect(
    screen.getByText(
      /6 failures and 2 suspensions from 7 completed orders on 1 asset\./
    )
  ).toBeInTheDocument();
  expect(card('Shape β')).toHaveTextContent('2.41');
  expect(card('Scale η')).toHaveTextContent('813 h');
  expect(card('Probability plot R²')).toHaveTextContent('0.973');
  expect(card('B10 life (10% failed)')).toHaveTextContent('320 h');
  expect(card('Failure pattern')).toHaveTextContent('Wear-out');
  expect(
    screen.getByText('β 2.41 is above 1: the failure rate rises with age.')
  ).toBeInTheDocument();
  const table = screen.getByRole('table', {
    name: 'Both estimates; the headline is Median-rank regression',
  });
  expect(table).toHaveTextContent('Maximum likelihood2.9790');
  expect(
    screen.getByText(/from new: 168 h 97.8%, 720 h 46.1%\./)
  ).toBeInTheDocument();
  const plot = screen.getByRole('img');
  expect(plot).toHaveAttribute(
    'aria-label',
    'Weibull probability plot: 6 failures by hours in service and median rank, with the fitted line for β 2.4 and η 810 hours.'
  );
  expect(plot.querySelectorAll('circle')).toHaveLength(6);
  expect(plot).toHaveTextContent('10%');
  expect(plot).toHaveTextContent('63.2%');
  expect(
    screen.getByText(/about 0.612 per hour against 1.39 per hour/)
  ).toHaveTextContent('a saving of 55.9%');

  vi.mocked(apiRequest).mockResolvedValue({} as never);
  fireEvent.click(
    screen.getByRole('button', { name: 'Create a schedule every 14 days' })
  );
  await waitFor(() =>
    expect(messages).toEqual([
      'Preventive schedule created for Pump A: replace every 14 days.',
    ])
  );
  const [path, options] = vi.mocked(apiRequest).mock.calls[1];
  expect(path).toBe('/maintenance-schedules');
  expect(options?.method).toBe('POST');
  const body = JSON.parse(String(options?.body));
  expect(body).toMatchObject({
    assetId: 'a1',
    title: 'Age-based replacement (LEAK)',
    maintenanceType: 'preventive',
    intervalDays: 14,
  });
  expect(body.description).toContain('every 340.2 hours saves about 55.9%');
  expect(Date.parse(body.firstDueAt) - Date.now()).toBeGreaterThan(
    13 * 86400000
  );
});

it('pools equipment types and reports thin data, intervals it cannot schedule and errors', async () => {
  setup();
  expect(
    screen.getByRole('option', { name: 'Fan: axial' })
  ).toBeInTheDocument();
  choose('Weibull scope', 'type:Fan: axial');
  vi.mocked(apiRequest).mockResolvedValueOnce(insufficient as never);
  analyse();
  expect(
    await screen.findByText(/a Weibull fit needs at least 3/)
  ).toBeInTheDocument();
  expect(Object.fromEntries(requested().searchParams)).toMatchObject({
    equipmentType: 'Fan: axial',
  });
  expect(requested().searchParams.has('preventiveCost')).toBe(false);
  expect(requested().searchParams.has('problemCode')).toBe(false);
  expect(screen.queryByText('Failure pattern')).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();

  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    scope: { ...fitted.scope, assetId: null, equipmentType: 'Fan: axial' },
    data: { ...fitted.data, excluded: 1, truncated: true },
    likelihood: null,
    plot: { ...fitted.plot, truncated: true },
  } as never);
  analyse();
  expect(
    await screen.findByText(/analyse one asset to schedule it/)
  ).toBeInTheDocument();
  expect(
    screen.getByText(/1 order overlapped unfinished work/)
  ).toBeInTheDocument();
  expect(screen.getByText(/Only the newest 20,000 orders/)).toBeInTheDocument();
  expect(screen.getByText(/The plot shows 200 failures/)).toBeInTheDocument();
  expect(screen.getByRole('table')).toHaveTextContent(
    'No estimate for these lives'
  );
  expect(
    screen.queryByRole('button', { name: /Create a schedule/ })
  ).toBeNull();

  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    interval: {
      recommended: false,
      reason:
        'Replacing on age would save less than 1% over running to failure.',
      hours: null,
      days: null,
      costRate: null,
      runToFailureCostRate: 1.4,
      savingPercent: null,
    },
  } as never);
  analyse();
  expect(
    await screen.findByText(
      'Replacing on age would save less than 1% over running to failure.'
    )
  ).toBeInTheDocument();

  choose('Planned replacement cost (optional)', '100');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enter both costs to recommend a replacement interval, or leave both empty.'
  );
  expect(apiRequest).toHaveBeenCalledTimes(3);
  choose('Planned replacement cost (optional)', '');
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose either assetId or equipmentType.', 400)
  );
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose either assetId or equipmentType.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The life analysis could not be loaded.'
  );
});

it('offers schedules only within the schedule limits', async () => {
  setup();
  choose('Weibull scope', 'asset:a2');
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    scope: { ...fitted.scope, problemCode: null },
    interval: { ...fitted.interval!, hours: 9, days: 0.38 },
  } as never);
  analyse();
  // Rounding 9 hours up to a daily schedule would replace far too late.
  expect(
    await screen.findByText(/an interval under a day cannot be scheduled/)
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: /Create a schedule/ })
  ).not.toBeInTheDocument();
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    interval: { ...fitted.interval!, hours: 36, days: 1.5 },
  } as never);
  analyse();
  expect(
    await screen.findByRole('button', {
      name: 'Create a schedule every 2 days',
    })
  ).toBeEnabled();
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    interval: { ...fitted.interval!, hours: 96000, days: 4000 },
  } as never);
  analyse();
  expect(
    await screen.findByText(/so this interval cannot be scheduled/)
  ).toBeInTheDocument();
});

it('ignores a response after the inputs change', async () => {
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  setup();
  choose('Weibull scope', 'asset:a1');
  analyse();
  expect(screen.getByRole('button', { name: 'Analysing...' })).toBeDisabled();
  choose('Weibull window', '10');
  await act(async () => finish(fitted as never));
  expect(screen.queryByText('Failure pattern')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Analyse life data' })
  ).toBeEnabled();
});
