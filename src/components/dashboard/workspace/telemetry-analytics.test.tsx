import {
  fireEvent,
  render,
  screen,
  cleanup,
  act,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TelemetryAnalytics } from './telemetry-analytics';
import { apiRequest } from '@/lib/api-client';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
vi.mock('recharts', () => ({
  ResponsiveContainer: () => null,
  Line: () => null,
  LineChart: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const summary = {
  assetId: 'one',
  metric: 'temperature_celsius',
  bucket: 'hour',
  since: '2026-01-01',
  until: '2026-01-02',
  totals: { count: 2, min: 10, max: 20, average: 15 },
  buckets: [
    {
      start: '2026-01-01T00:00:00.000Z',
      count: 2,
      min: 10,
      max: 20,
      average: 15,
    },
  ],
};
it('renders aggregate values in an accessible table with a bounded query', async () => {
  vi.mocked(apiRequest).mockResolvedValue(summary as never);
  render(<TelemetryAnalytics assetId="one" />);
  fireEvent.click(screen.getByRole('button', { name: 'Load summary' }));
  expect(await screen.findByRole('table')).toHaveTextContent(
    '2026-01-01T00:00:00.000Z'
  );
  expect(screen.getByRole('status')).toHaveTextContent('Mean: 15');
  expect(vi.mocked(apiRequest).mock.calls[0][0]).toContain('bucket=hour');
});
it('discards an old response when the requested metric changes', async () => {
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(<TelemetryAnalytics assetId="one" />);
  fireEvent.click(screen.getByRole('button', { name: 'Load summary' }));
  fireEvent.change(screen.getByLabelText('Metric name'), {
    target: { value: 'voltage' },
  });
  await act(async () => finish(summary as never));
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Load summary' })).toBeEnabled();
});
