import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { EnergyPerformanceSection } from './energy-performance';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, EnergyDay, EnergyPerformance } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-28T10:00:00.000Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
const assets = [
  { id: 'a1', name: 'Press A' },
  { id: 'a2', name: 'Compressor' },
  { id: 'a3', name: 'Line end' },
] as Asset[];
const measured = (
  date: string,
  period: EnergyDay['period'],
  energy: number,
  goodUnits: number,
  expected: number,
  cusum: number,
  flag: EnergyDay['flag'] = null
): EnergyDay => ({
  date,
  period,
  coverage: 1,
  energy,
  goodUnits,
  energyPerUnit: energy / goodUnits,
  expected,
  lower: expected - 5,
  upper: expected + 5,
  flag,
  cusum,
  extrapolated: false,
});
const fitted: EnergyPerformance = {
  parameters: {
    assetIds: ['a1', 'a2'],
    outputAssetIds: ['a1'],
    metric: 'energy_kwh',
    measure: 'counter',
    confidence: 0.95,
    baseline: { start: '2026-09-28', end: '2026-10-01', days: 4 },
    reporting: { start: '2026-10-02', end: '2026-10-05', days: 4 },
  },
  data: {
    assets: [
      { assetId: 'a1', name: 'Press A', readings: 193, resets: 0, gaps: 0 },
      { assetId: 'a2', name: 'Compressor', readings: 192, resets: 1, gaps: 2 },
    ],
    output: [{ assetId: 'a1', name: 'Press A', runs: 8 }],
    maximumGapHours: 26,
  },
  status: 'fitted',
  reason: null,
  model: {
    days: 4,
    degreesOfFreedom: 2,
    intercept: {
      estimate: 50,
      standardError: 1.25,
      tStatistic: 40,
      pValue: 0.0006,
    },
    slope: {
      estimate: 0.5,
      standardError: 0.004,
      tStatistic: 125,
      pValue: 0.00006,
    },
    rSquared: 0.9993,
    residualStandardError: 2.04,
    production: { minimum: 100, maximum: 400, mean: 250 },
  },
  baseline: {
    days: 4,
    energy: 700,
    goodUnits: 1000,
    energyPerUnit: 0.7,
    flagged: { above: 0, below: 0 },
  },
  reporting: {
    days: 3,
    energy: 450,
    goodUnits: 800,
    energyPerUnit: 0.5625,
    flagged: { above: 1, below: 1 },
    expected: 500,
    expectedEnergyPerUnit: 0.625,
    savings: 50,
    savingsLower: 31.5,
    savingsUpper: 68.5,
    savingsPercent: 10,
    extrapolated: 0,
  },
  daily: [
    measured('2026-09-28', 'baseline', 102, 100, 100, 2),
    measured('2026-09-29', 'baseline', 98, 100, 100, 0),
    measured('2026-09-30', 'baseline', 252, 400, 250, 2),
    measured('2026-10-01', 'baseline', 248, 400, 250, 0),
    measured('2026-10-02', 'reporting', 260, 400, 250, 10, 'above'),
    {
      ...measured('2026-10-03', 'reporting', 0, 300, 0, 0),
      coverage: 0.9583,
      energy: null,
      energyPerUnit: null,
      expected: null,
      lower: null,
      upper: null,
      cusum: null,
    },
    measured('2026-10-04', 'reporting', 60, 100, 100, -30, 'below'),
    measured('2026-10-05', 'reporting', 130, 300, 200, -100),
  ],
  weekly: [
    {
      start: '2026-09-28',
      period: 'baseline',
      days: 4,
      energy: 700,
      goodUnits: 1000,
      energyPerUnit: 0.7,
      expected: 700,
    },
    {
      start: '2026-09-28',
      period: 'reporting',
      days: 3,
      energy: 450,
      goodUnits: 800,
      energyPerUnit: 0.5625,
      expected: 500,
    },
  ],
  interpretation:
    'Over 4 measured baseline days, daily energy = 50 + 0.5 × good units.',
};
const insufficient: EnergyPerformance = {
  ...fitted,
  status: 'insufficient-data',
  reason: 'too-few-days',
  model: null,
  reporting: {
    ...fitted.reporting,
    flagged: { above: 0, below: 0 },
    expected: null,
    expectedEnergyPerUnit: null,
    savings: null,
    savingsLower: null,
    savingsUpper: null,
    savingsPercent: null,
  },
  daily: fitted.daily.map((day) => ({
    ...day,
    expected: null,
    lower: null,
    upper: null,
    flag: null,
    cusum: null,
  })),
  weekly: fitted.weekly.map((week) => ({ ...week, expected: null })),
  interpretation:
    '3 baseline days of 4 had readings covering all 24 hours on every asset; a baseline model needs at least 10.',
};
function setup() {
  render(<EnergyPerformanceSection assets={assets} />);
}
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const meters = (...ids: string[]) => {
  const select = screen.getByLabelText('Energy meters') as HTMLSelectElement;
  for (const option of Array.from(select.options))
    option.selected = ids.includes(option.value);
  fireEvent.change(select);
};
const analyse = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'Analyse energy performance' })
  );
const requested = (call = 0) =>
  new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[call][0])
  );
const card = (label: string) => screen.getByText(label).parentElement;

it('analyses the default periods and shows the savings, charts and tables', async () => {
  vi.mocked(apiRequest).mockResolvedValue(fitted as never);
  setup();
  // The API's defaults: four weeks to yesterday after eight weeks of baseline.
  expect(screen.getByLabelText('Baseline from')).toHaveValue('2026-08-05');
  expect(screen.getByLabelText('Baseline to')).toHaveValue('2026-09-29');
  expect(screen.getByLabelText('Reporting from')).toHaveValue('2026-09-30');
  expect(screen.getByLabelText('Reporting to')).toHaveValue('2026-10-27');
  meters('a1', 'a2');
  choose('Output counted on', 'a1');
  analyse();
  expect(await screen.findByText('Energy saved')).toBeInTheDocument();
  const url = requested();
  expect(url.pathname).toBe('/energy/performance');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    assetIds: 'a1,a2',
    outputAssetIds: 'a1',
    metric: 'energy_kwh',
    measure: 'counter',
    baselineStart: '2026-08-05',
    baselineEnd: '2026-09-29',
    reportingStart: '2026-09-30',
    reportingEnd: '2026-10-27',
    confidence: '0.95',
  });
  expect(screen.getByText(fitted.interpretation)).toBeInTheDocument();
  expect(card('Baseline energy per good unit')).toHaveTextContent('0.7');
  expect(card('Reporting energy per good unit')).toHaveTextContent('0.5625');
  expect(card('Expected energy per good unit')).toHaveTextContent('0.625');
  expect(card('Energy saved')).toHaveTextContent('50 (10%)');
  expect(card('Savings 95% interval')).toHaveTextContent('31.5 to 68.5');
  expect(card('Baseline model R²')).toHaveTextContent('1.00');
  expect(
    screen.getByText(/^Baseline model over 4 days: energy a day = 50/)
  ).toHaveTextContent(
    '(standard error 1.25) + 0.5 (standard error 0.004) × good units; slope p-value 0.00006, residual standard error 2.04 a day, fitted for 100-400 good units a day.'
  );
  const [enpi, cusum] = screen.getAllByRole('img');
  expect(enpi).toHaveAttribute(
    'aria-label',
    'Energy per good unit on 7 measured days with output, with what the baseline model expects for each.'
  );
  expect(enpi.querySelectorAll('circle')).toHaveLength(7);
  expect(enpi.querySelectorAll('.text-primary line')).toHaveLength(7);
  expect(enpi.querySelectorAll('circle.text-destructive')).toHaveLength(1);
  expect(enpi.querySelectorAll('circle.text-chart-2')).toHaveLength(1);
  expect(enpi).toHaveTextContent('Reporting');
  expect(cusum).toHaveAttribute(
    'aria-label',
    'CUSUM of actual less expected energy over 7 measured days, ending at -100; below 0 means energy saved against the baseline.'
  );
  expect(
    screen.getByText(
      'Compressor: 192 readings of energy_kwh, 1 counter reset, 2 gaps over 26 hours.'
    )
  ).toBeInTheDocument();
  expect(
    screen.getByText('Output: 8 production runs on Press A.')
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'Days left out for lacking readings in part of the day: 1 of 8.'
    )
  ).toBeInTheDocument();
  const flagged = screen.getByRole('table', {
    name: 'Days outside the 95% prediction interval',
  });
  const rows = within(flagged).getAllByRole('row');
  expect(rows).toHaveLength(3);
  expect(rows[1]).toHaveTextContent('reporting400260 (above)250245-255');
  expect(rows[2]).toHaveTextContent('reporting10060 (below)10095-105');
  const weeks = within(
    screen.getByRole('table', { name: /by ISO week/ })
  ).getAllByRole('row');
  expect(weeks[1]).toHaveTextContent('baseline47001,0000.7700');
  expect(weeks[2]).toHaveTextContent('reporting34508000.5625500');
});

it('shows the per-unit figures without a model, and what more energy means', async () => {
  setup();
  meters('a3');
  choose('Energy readings are', 'power');
  choose('Energy reading key', ' power_kw ');
  choose('Prediction interval', '0.9');
  vi.mocked(apiRequest).mockResolvedValueOnce(insufficient as never);
  analyse();
  expect(
    await screen.findByText(insufficient.interpretation)
  ).toBeInTheDocument();
  expect(Object.fromEntries(requested().searchParams)).toMatchObject({
    assetIds: 'a3',
    metric: 'power_kw',
    measure: 'power',
    confidence: '0.9',
  });
  expect(requested().searchParams.has('outputAssetIds')).toBe(false);
  expect(card('Reporting energy per good unit')).toBeInTheDocument();
  expect(screen.queryByText('Energy saved')).not.toBeInTheDocument();
  expect(screen.queryByText(/^Baseline model over/)).not.toBeInTheDocument();
  expect(screen.getAllByRole('img')).toHaveLength(1);
  expect(
    screen.queryByRole('table', { name: /prediction interval/ })
  ).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('table', { name: /by ISO week/ })).getAllByRole(
      'row'
    )[1]
  ).toHaveTextContent('baseline47001,0000.7none');

  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    model: {
      ...fitted.model!,
      slope: { ...fitted.model!.slope, pValue: null },
    },
    reporting: {
      ...fitted.reporting,
      savings: -40,
      savingsPercent: null,
      savingsLower: -60,
      savingsUpper: -20,
    },
  } as never);
  analyse();
  expect(
    await screen.findByText('Energy used beyond expected')
  ).toBeInTheDocument();
  expect(card('Energy used beyond expected')).toHaveTextContent(/expected40$/);
  expect(screen.getByText(/slope p-value none/)).toBeInTheDocument();
});

it('keeps the energy per unit of days with little output on the scale', async () => {
  const sparse = fitted.daily.map((day) =>
    day.date === '2026-10-05'
      ? { ...day, goodUnits: 2, energyPerUnit: 65, expected: null }
      : day
  );
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    daily: sparse,
  } as never);
  setup();
  meters('a1');
  analyse();
  const [enpi] = await screen.findAllByRole('img');
  expect(enpi.getAttribute('aria-label')).toMatch(
    /; days of little output above the scale sit on its top edge: 1\.$/
  );
  expect(enpi.querySelectorAll('circle[fill-opacity="0"]')).toHaveLength(1);
  // Its expected value is left off rather than drawn on the edge too.
  expect(enpi.querySelectorAll('.text-primary line')).toHaveLength(6);
});

it('draws charts with negative values and leaves out what it cannot draw', async () => {
  const negative = fitted.daily.map((day, index) =>
    day.energy === null
      ? day
      : {
          ...day,
          energyPerUnit: index === 0 ? -0.2 : day.energyPerUnit,
          cusum: index < 4 ? day.cusum : null,
        }
  );
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    daily: negative,
  } as never);
  setup();
  meters('a1');
  analyse();
  const charts = await screen.findAllByRole('img');
  expect(charts).toHaveLength(2);
  // The zero line joins the axes when values fall below 0.
  expect(
    charts[0].querySelectorAll('.text-muted-foreground line')
  ).toHaveLength(4);
  expect(
    charts[1].querySelectorAll('.text-muted-foreground line')
  ).toHaveLength(4);
  cleanup();

  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    daily: fitted.daily.map((day) => ({
      ...day,
      energyPerUnit: null,
      cusum: day.date === '2026-09-28' ? 0 : null,
    })),
  } as never);
  setup();
  meters('a1');
  analyse();
  expect(await screen.findByText('Energy saved')).toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});

it('labels a short reporting period on the left of its rule', async () => {
  const long = [
    ...Array.from({ length: 30 }, (_, index) =>
      measured(
        new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10),
        'baseline',
        100,
        100,
        100,
        0
      )
    ),
    measured('2026-10-01', 'reporting', 90, 100, 100, -10),
  ];
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...fitted,
    daily: long,
  } as never);
  setup();
  meters('a1');
  analyse();
  for (const chart of await screen.findAllByRole('img'))
    expect(within(chart).getByText('Reporting')).toHaveAttribute(
      'text-anchor',
      'end'
    );
  cleanup();
  vi.mocked(apiRequest).mockResolvedValueOnce(fitted as never);
  setup();
  meters('a1');
  analyse();
  const [enpi] = await screen.findAllByRole('img');
  expect(within(enpi).getByText('Reporting')).toHaveAttribute(
    'text-anchor',
    'start'
  );
});

it('refuses incomplete forms and shows errors', async () => {
  setup();
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose at least one metered asset.'
  );
  meters('a1');
  choose('Energy reading key', ' ');
  analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Enter the reading key of the energy counter or power samples.'
  );
  choose('Energy reading key', 'kwh');
  choose('Baseline to', '');
  analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Enter the first and last day of both periods.'
  );
  expect(apiRequest).not.toHaveBeenCalled();
  choose('Baseline to', '2026-09-29');
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError(
      'Choose a baseline of 10-366 days that ends before a reporting period of 1-366 days.',
      400
    )
  );
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose a baseline of 10-366 days'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The energy performance could not be loaded.'
  );
});

it('limits the meters to twenty', async () => {
  const many = Array.from({ length: 21 }, (_, index) => ({
    id: `m${index}`,
    name: `Meter ${index}`,
  })) as Asset[];
  render(<EnergyPerformanceSection assets={many} />);
  meters(...many.map((asset) => asset.id));
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose at most 20 metered assets.'
  );
  expect(apiRequest).not.toHaveBeenCalled();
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
  meters('a1');
  analyse();
  expect(screen.getByRole('button', { name: 'Analysing...' })).toBeDisabled();
  choose('Reporting from', '2026-10-01');
  await act(async () => finish(fitted as never));
  expect(screen.queryByText('Energy saved')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Analyse energy performance' })
  ).toBeEnabled();
});
