import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AssetHealthPanel,
  HealthBadge,
  trendText,
  WorstAssetsCard,
} from './asset-health';
import { apiRequest } from '@/lib/api-client';
import type { AssetHealth, FleetHealth } from '@/server/operations';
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
    criticality: null,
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

describe('the worst assets card', () => {
  const item = (
    name: string,
    score: number,
    band: FleetHealth['items'][number]['band'],
    driver: string | null
  ): FleetHealth['items'][number] => ({
    asset: { ...health.asset, id: name, name },
    score,
    band,
    trend: { previousScore: score + 10, change: -10, direction: 'worsening' },
    mainDriver: driver === null ? null : { key: 'backlog', driver },
  });
  const ranking: FleetHealth = {
    asOf: '2026-10-28T00:00:00.000Z',
    comparedWith: '2026-09-28T00:00:00.000Z',
    bands: { good: 1, watch: 2, poor: 2, critical: 1 },
    items: [
      item('Press', 31, 'critical', '5 open work orders.'),
      item('Pump', 45, 'poor', '1 critical alert active.'),
      item('Fan', 52, 'poor', 'Last reading 30 hours ago.'),
      item('Saw', 64, 'watch', '2 failures in the last 365 days.'),
      item('Lathe', 70, 'watch', '1 overdue by 3 days.'),
      item('Drill', 100, 'good', null),
    ],
    total: 6,
    limit: 100,
    offset: 0,
  };

  it('lists the five lowest scores with what drives each', () => {
    const refresh = vi.fn();
    render(
      <WorstAssetsCard health={ranking} busy={false} onRefresh={refresh} />
    );
    expect(screen.getByText(/across 6 assets in service/)).toHaveTextContent(
      '1 good, 2 watch, 2 poor, 1 critical across 6 assets'
    );
    const list = screen.getByRole('list', { name: 'Lowest health first' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent?.split(' ')[1])).toEqual([
      '31',
      '45',
      '52',
      '64',
      '70',
    ]);
    expect(rows[0]).toHaveTextContent(
      'Health 31 criticalPress5 open work orders. Worsening: -10 over 30 days (was 41).'
    );
    expect(within(rows[0]).queryByText(/^Class /)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh health' }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('shows the criticality class beside the health of an assessed asset', () => {
    const press = ranking.items[0];
    const assessed: FleetHealth['items'][number] = {
      ...press,
      asset: {
        ...press.asset,
        criticality: {
          assetId: 'Press',
          safety: 5,
          environment: 2,
          production: 4,
          cost: 3,
          likelihood: 4,
          consequence: 5,
          riskScore: 20,
          riskClass: 'A',
          defaultPriority: 'high',
          note: '',
          assessedAt: '2026-10-01T00:00:00.000Z',
          assessedByName: 'Alice',
          version: 1,
        },
      },
    };
    render(
      <WorstAssetsCard
        health={{ ...ranking, items: [assessed, ...ranking.items.slice(1)] }}
        busy={false}
        onRefresh={() => {}}
      />
    );
    const rows = within(
      screen.getByRole('list', { name: 'Lowest health first' })
    ).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Health 31 criticalPressClass A');
    expect(within(rows[1]).queryByText(/^Class /)).not.toBeInTheDocument();
  });

  it('says when nothing calls for attention, nothing is ranked or a ranking is under way', () => {
    const { rerender } = render(
      <WorstAssetsCard
        health={{ ...ranking, items: ranking.items.slice(5), total: 1 }}
        busy
        onRefresh={() => {}}
      />
    );
    expect(screen.getByText(/across 1 asset in service/)).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Nothing calls for attention.'
    );
    expect(
      screen.getByRole('button', { name: 'Refresh health' })
    ).toBeDisabled();
    rerender(
      <WorstAssetsCard
        health={{ ...ranking, items: [], total: 0 }}
        busy={false}
        onRefresh={() => {}}
      />
    );
    expect(
      screen.getByText('No assets in service to rank.')
    ).toBeInTheDocument();
    rerender(
      <WorstAssetsCard health={null} busy={false} onRefresh={() => {}} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Ranking assets by health...'
    );
  });
});
