import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TelemetryAnomalyPanel } from './telemetry-anomalies';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { TelemetryAnomalies } from '@/server/telemetry-anomalies';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const result: TelemetryAnomalies = {
  assetId: 'pump',
  metric: 'vibration',
  since: '2026-01-01T00:00:00.000Z',
  until: '2026-01-08T00:00:00.000Z',
  cutoff: 3.5,
  sampleCount: 120,
  truncated: false,
  baseline: { count: 120, median: 1.25, spread: 0.1, method: 'mad' },
  anomalyCount: 3,
  anomalies: [
    {
      at: '2026-01-03T00:00:00.000Z',
      value: 9.5,
      score: 82.5,
      direction: 'high',
    },
    {
      at: '2026-01-04T00:00:00.000Z',
      value: 0.1,
      score: -11.5,
      direction: 'low',
    },
  ],
  trend: {
    slopePerHour: 0.0125,
    intercept: 1,
    rSquared: 0.81,
    projectedCrossingAt: '2026-01-20T00:00:00.000Z',
  },
};
it('requests a bounded analysis and explains unusual readings and drift', async () => {
  vi.mocked(apiRequest).mockResolvedValue(result as never);
  render(<TelemetryAnomalyPanel assetId="pump" />);
  fireEvent.change(screen.getByLabelText('Reading to analyze'), {
    target: { value: 'vibration' },
  });
  fireEvent.change(screen.getByLabelText('Sensitivity'), {
    target: { value: '5' },
  });
  fireEvent.change(screen.getByLabelText('Analysis window'), {
    target: { value: '30' },
  });
  fireEvent.change(screen.getByLabelText('Project trend to level'), {
    target: { value: '4' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Analyze readings' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    '120 readings of vibration analyzed; 3 unusual. Baseline: median 1.25 using median absolute deviation.'
  );
  const url = new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
  );
  expect(url.pathname).toBe('/assets/pump/telemetry/anomalies');
  expect(url.searchParams.get('cutoff')).toBe('5');
  expect(url.searchParams.get('projectTo')).toBe('4');
  const since = Date.parse(url.searchParams.get('since')!);
  const until = Date.parse(url.searchParams.get('until')!);
  expect(until - since).toBe(30 * 86400000);
  expect(screen.getByText(/\+0\.013 per hour \(R² 0\.81\)/)).toHaveTextContent(
    'reaches 4 around'
  );
  expect(screen.getByRole('table')).toHaveTextContent('strongest 2');
  expect(screen.getByRole('table')).toHaveTextContent('-11.5 (low)');
});
it('describes missing projections, truncation and empty results', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    ...result,
    truncated: true,
    anomalyCount: 0,
    anomalies: [],
    baseline: { count: 3, median: null, spread: null, method: 'insufficient' },
    trend: { ...result.trend!, slopePerHour: -2, projectedCrossingAt: null },
  } as never);
  render(<TelemetryAnomalyPanel assetId="pump" />);
  fireEvent.change(screen.getByLabelText('Project trend to level'), {
    target: { value: '50' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Analyze readings' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    '(newest 5000 in the window); 0 unusual. Baseline: none using too few readings.'
  );
  expect(screen.getByText(/-2 per hour/)).toHaveTextContent(
    'not heading to 50 within a year'
  );
  expect(
    screen.getByText('No unusual readings at this sensitivity.')
  ).toBeInTheDocument();
  expect(
    new URL(
      'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
    ).searchParams.get('projectTo')
  ).toBe('50');
});
it('shows errors and discards responses for a changed request', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose an ordered time range.', 400)
  );
  render(<TelemetryAnomalyPanel assetId="pump" />);
  fireEvent.click(screen.getByRole('button', { name: 'Analyze readings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose an ordered time range.'
  );
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Analyze readings' }));
  fireEvent.change(screen.getByLabelText('Reading to analyze'), {
    target: { value: 'pressure' },
  });
  await act(async () => finish(result as never));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Analyze readings' })
  ).toBeEnabled();
});
it('reports a generic failure message for unexpected errors', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  render(<TelemetryAnomalyPanel assetId="pump" />);
  fireEvent.click(screen.getByRole('button', { name: 'Analyze readings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Analysis could not be loaded.'
  );
});
