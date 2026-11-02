import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { ReliabilityGrowthSection } from './reliability-growth';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, FailureCode, GrowthReport } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const YEAR = 365.25 * 86400000;
const assets = [
  { id: 'a1', name: 'Pump A', equipmentType: 'Pump' },
  { id: 'a2', name: 'Pump B', equipmentType: 'Pump' },
  { id: 'a3', name: 'Fan', equipmentType: 'Fan: axial' },
] as Asset[];
const codes = [
  { id: null, kind: 'problem', code: 'LEAK', label: 'Leak', active: true },
  { id: null, kind: 'cause', code: 'WEAR', label: 'Wear', active: true },
] as FailureCode[];
const split: GrowthReport = {
  scope: { assetId: null, equipmentType: null, problemCode: null, assets: 3 },
  window: {
    since: '2016-11-01T00:00:00.000Z',
    until: '2026-11-01T00:00:00.000Z',
  },
  data: {
    failures: 41,
    excluded: 0,
    ordersRead: 45,
    truncated: false,
    operatingHours: 12400,
    assetsInService: 3,
  },
  status: 'fitted',
  confidence: 0.9,
  fit: {
    beta: 0.6213,
    betaUnbiased: 0.606,
    lambda: 0.1162,
    betaLower: 0.4512,
    betaUpper: 0.8215,
    trend: 'improving',
  },
  goodnessOfFit: {
    statistic: 0.2391,
    criticalValue: 0.1723,
    significance: 0.1,
    rejected: true,
  },
  changePoint: {
    operatingHours: 3050,
    at: '2024-03-12T08:00:00.000Z',
    likelihoodRatio: 24.8,
    segments: [
      {
        fromHours: 0,
        toHours: 3050,
        failures: 30,
        beta: 1.04,
        lambda: 0.0072,
        betaLower: 0.77,
        betaUpper: 1.41,
        trend: 'steady',
      },
      {
        fromHours: 3050,
        toHours: 12400,
        failures: 11,
        beta: 0.98,
        lambda: 0.0013,
        betaLower: 0.6,
        betaUpper: 1.6,
        trend: 'steady',
      },
    ],
  },
  current: {
    basis: 'latest-segment',
    mtbfHours: 410.2,
    cumulativeMtbfHours: 302.4,
  },
  projection: { days: 30, operatingHours: 2160, expectedFailures: 1.79 },
  interpretation: 'β 0.621 (90% interval 0.451-0.822) is below 1.',
  plot: {
    points: [
      { hours: 40, failures: 1 },
      { hours: 300, failures: 2 },
      { hours: 1200, failures: 3 },
      { hours: 12000, failures: 41 },
    ],
    truncated: false,
    curves: [
      [
        { hours: 40, failures: 3.1 },
        { hours: 12400, failures: 41 },
      ],
      [
        { hours: 40, failures: 0.4 },
        { hours: 3050, failures: 30 },
      ],
      [
        { hours: 3050, failures: 30 },
        { hours: 12400, failures: 41 },
      ],
    ],
  },
};
const insufficient: GrowthReport = {
  ...split,
  data: { ...split.data, failures: 2 },
  status: 'insufficient-data',
  fit: null,
  goodnessOfFit: null,
  changePoint: null,
  current: null,
  projection: null,
  interpretation:
    '2 failures found; a reliability growth fit needs at least 3.',
  plot: { ...split.plot, curves: [] },
};
function setup() {
  render(<ReliabilityGrowthSection assets={assets} failureCodes={codes} />);
}
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const analyse = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'Analyse reliability growth' })
  );
const requested = (call = 0) =>
  new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[call][0])
  );
const card = (label: string) => screen.getByText(label).parentElement;

it('analyses the whole workspace by default, with the rates and the change point', async () => {
  vi.mocked(apiRequest).mockResolvedValue(split as never);
  setup();
  expect(
    Array.from(
      (screen.getByLabelText('Growth failure mode') as HTMLSelectElement)
        .options
    ).map((option) => option.text)
  ).toEqual(['All failures', 'LEAK - Leak']);
  analyse();
  expect(await screen.findByText('Reliability trend')).toBeInTheDocument();
  const url = requested();
  expect(url.pathname).toBe('/reliability/growth');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    confidence: '0.9',
    horizonDays: '30',
  });
  for (const name of ['assetId', 'equipmentType', 'problemCode'])
    expect(url.searchParams.has(name)).toBe(false);
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(10 * YEAR);
  expect(
    screen.getByText(
      '41 failures over 12,400 operating hours on 3 assets, from 45 completed orders.'
    )
  ).toBeInTheDocument();
  expect(card('Growth shape β')).toHaveTextContent('0.621');
  expect(card('β 90% interval')).toHaveTextContent('0.451-0.822');
  expect(card('Reliability trend')).toHaveTextContent('Improving');
  expect(card('Instantaneous MTBF')).toHaveTextContent('410 h');
  expect(card('Cumulative MTBF')).toHaveTextContent('302 h');
  expect(card('Failures expected in 30 days')).toHaveTextContent('1.79');
  expect(
    screen.getByText('β 0.621 (90% interval 0.451-0.822) is below 1.')
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Cramér-von Mises goodness of fit: 0.239 against 0.172/)
  ).toHaveTextContent('at 10% significance; a single power law is rejected.');
  const table = screen.getByRole('table', {
    name: /^Change point at 3,050 operating hours, after the failure of/,
  });
  const rows = within(table).getAllByRole('row');
  expect(rows[1]).toHaveTextContent('Before (0-3,050 h)301.040.77-1.41Steady');
  expect(rows[2]).toHaveTextContent(
    'After (3,050-12,400 h)110.980.6-1.6Steady'
  );
  const plot = screen.getByRole('img');
  expect(plot).toHaveAttribute(
    'aria-label',
    'Cumulative failures against operating hours on log-log axes: 4 failures with the fitted line for β 0.62 and the two segments either side of the change point.'
  );
  expect(plot.querySelectorAll('circle')).toHaveLength(4);
  const lines = plot.querySelectorAll('polyline');
  expect(lines).toHaveLength(3);
  expect(lines[0]).not.toHaveAttribute('stroke-dasharray');
  expect(lines[1]).toHaveAttribute('stroke-dasharray', '4 3');
  expect(
    screen.getByText(/Dashed lines are the two segments/)
  ).toBeInTheDocument();
});

it('pools a type or analyses one asset and failure mode, and reports thin data', async () => {
  setup();
  choose('Growth scope', 'type:Fan: axial');
  choose('Growth confidence', '0.95');
  choose('Projection horizon (days)', '7');
  vi.mocked(apiRequest).mockResolvedValueOnce(insufficient as never);
  analyse();
  expect(
    await screen.findByText(/a reliability growth fit needs at least 3/)
  ).toBeInTheDocument();
  expect(Object.fromEntries(requested().searchParams)).toMatchObject({
    equipmentType: 'Fan: axial',
    confidence: '0.95',
    horizonDays: '7',
  });
  expect(screen.queryByText('Reliability trend')).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();

  choose('Growth scope', 'asset:a1');
  choose('Growth failure mode', 'LEAK');
  choose('Growth window', '3');
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...split,
    confidence: 0.95,
    goodnessOfFit: { ...split.goodnessOfFit!, rejected: false },
    changePoint: null,
    data: { ...split.data, excluded: 1, truncated: true },
    plot: {
      ...split.plot,
      truncated: true,
      curves: split.plot.curves.slice(0, 1),
    },
  } as never);
  analyse();
  expect(await screen.findByText('β 95% interval')).toBeInTheDocument();
  const url = requested(1);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    assetId: 'a1',
    problemCode: 'LEAK',
  });
  expect(url.searchParams.has('equipmentType')).toBe(false);
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(3 * YEAR);
  expect(
    screen.getByText(/1 order overlapped unfinished work/)
  ).toBeInTheDocument();
  expect(screen.getByText(/Only the newest 20,000 orders/)).toBeInTheDocument();
  expect(screen.getByText(/a single power law fits\./)).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByText(/The plot shows 200 failures/)).toBeInTheDocument();
  expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(
    /with the fitted line for β 0\.62\.$/
  );
});

it('refuses horizons out of range and shows errors', async () => {
  setup();
  // The browser's own validation holds back numbers outside 1-366 or with decimals.
  for (const value of ['0', '367', '1.5']) {
    choose('Projection horizon (days)', value);
    analyse();
  }
  choose('Projection horizon (days)', '');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enter a projection horizon of 1 to 366 whole days.'
  );
  expect(apiRequest).not.toHaveBeenCalled();
  choose('Projection horizon (days)', '366');
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError(
      'Choose assetId, equipmentType or neither for the whole workspace.',
      400
    )
  );
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose assetId, equipmentType or neither for the whole workspace.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The reliability growth analysis could not be loaded.'
  );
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
  analyse();
  expect(screen.getByRole('button', { name: 'Analysing...' })).toBeDisabled();
  choose('Growth window', '1');
  await act(async () => finish(split as never));
  expect(screen.queryByText('Reliability trend')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Analyse reliability growth' })
  ).toBeEnabled();
});
