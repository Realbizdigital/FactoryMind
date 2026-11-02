import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetHealthPanel, HealthBadge, trendText } from './asset-health';
import { apiRequest } from '@/lib/api-client';
import type { AssetHealth } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const health: AssetHealth = {
  asset: {
    id: 'pump',
    parentId: null,
    name: 'Pump',
    equipmentType: 'Pump',
    location: '',
    status: 'active',
    version: 1,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
  asOf: '2026-10-28T00:00:00.000Z',
  comparedWith: '2026-09-28T00:00:00.000Z',
  score: 59,
  band: 'poor',
  cappedBy: 'An unacknowledged critical alert holds the index at 59 or below.',
  components: [
    {
      key: 'alerts',
      label: 'Active alerts',
      applies: true,
      value: 50,
      weight: 25,
      effectiveWeight: 41.7,
      contribution: 20.8,
      driver: '1 critical alert active.',
    },
    {
      key: 'anomalies',
      label: 'Unusual readings',
      applies: false,
      value: null,
      weight: 15,
      effectiveWeight: 0,
      contribution: 0,
      driver: 'Too few readings in the last 7 days to screen.',
    },
  ],
  trend: { previousScore: 95, change: -36, direction: 'worsening' },
};

it('labels a score with its band for every reader', () => {
  render(<HealthBadge score={72} band="watch" />);
  expect(screen.getByText(/72 watch/)).toHaveTextContent('Health 72 watch');
});

it('describes the trend in one sentence', () => {
  expect(trendText(null)).toBe('Registered within 30 days, so no trend yet.');
  expect(
    trendText({ previousScore: 60, change: 12, direction: 'improving' })
  ).toBe('Improving: +12 over 30 days (was 60).');
  expect(trendText({ previousScore: 70, change: 0, direction: 'steady' })).toBe(
    'Steady: 0 over 30 days (was 70).'
  );
});

it('loads one asset and explains every component', async () => {
  vi.mocked(apiRequest).mockResolvedValue(health as never);
  render(<AssetHealthPanel assetId="pump" assetName="Pump" />);
  expect(screen.getByRole('status')).toHaveTextContent('Calculating health');
  const table = await screen.findByRole('table', {
    name: 'Health components of Pump',
  });
  expect(apiRequest).toHaveBeenCalledWith('/assets/pump/health');
  const panel = screen.getByRole('region', { name: 'Health of Pump' });
  expect(panel).toHaveTextContent(
    /^Health indexHealth 59 poorWorsening: -36 over 30 days \(was 95\)\.An unacknowledged critical alert/
  );
  const rows = within(table).getAllByRole('row');
  expect(rows[1]).toHaveTextContent(
    'Active alerts5041.7%20.81 critical alert active.'
  );
  expect(rows[2]).toHaveTextContent(
    'Unusual readingsNot scored0% (of 15%)0Too few readings'
  );
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('reports a failed load and ignores answers after closing', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('Not found.'));
  render(<AssetHealthPanel assetId="gone" assetName="Gone" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not found.');
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  render(<AssetHealthPanel assetId="gone" assetName="Gone" />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The health index could not be loaded.'
  );
  cleanup();
  let answer: (value: unknown) => void = () => {};
  vi.mocked(apiRequest).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }) as never
  );
  const { unmount } = render(
    <AssetHealthPanel assetId="pump" assetName="Pump" />
  );
  unmount();
  answer(health);
  await Promise.resolve();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
