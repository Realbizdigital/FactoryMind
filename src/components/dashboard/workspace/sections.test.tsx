import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetsSection } from './assets';
import { OrdersSection } from './work-orders';
import { ServerReportsSection } from './reports';
import { TelemetrySection } from './telemetry';
import { apiRequest } from '@/lib/api-client';
import type { Asset, WorkOrder } from '@/server/operations';
import type { ServerReport } from '@/server/reports';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
vi.mock('./telemetry-analytics', () => ({ TelemetryAnalytics: () => null }));
vi.mock('./telemetry-anomalies', () => ({
  TelemetryAnomalyPanel: () => null,
}));
vi.mock('./asset-health', async (original) => ({
  ...(await original<typeof import('./asset-health')>()),
  AssetHealthPanel: ({ assetName }: { assetName: string }) => (
    <p>Breakdown of {assetName}</p>
  ),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const asset: Asset = {
  id: 'asset-one',
  parentId: null,
  name: 'Motor one',
  equipmentType: 'Motor',
  location: '',
  status: 'active',
  criticality: null,
  version: 3,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const perform = async (run: () => Promise<unknown>) => {
  await run();
};
it('registers entered asset fields and submits the current version for status edits', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(<AssetsSection assets={[asset]} busy={false} perform={perform} />);
  fireEvent.change(screen.getByLabelText('Asset name'), {
    target: { value: 'New motor' },
  });
  fireEvent.change(screen.getByLabelText('Equipment type'), {
    target: { value: 'Motor' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Register asset' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      '/assets',
      expect.objectContaining({
        body: JSON.stringify({
          name: 'New motor',
          equipmentType: 'Motor',
          location: '',
          parentId: null,
        }),
      })
    )
  );
  fireEvent.change(screen.getByLabelText('Status for Motor one'), {
    target: { value: 'maintenance' },
  });
  expect(apiRequest).toHaveBeenCalledWith('/assets/asset-one', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'maintenance', version: 3 }),
  });
});
it('shows ranked health in the registry and opens one asset at a time', () => {
  const other = { ...asset, id: 'asset-two', name: 'Motor two' };
  render(
    <AssetsSection
      assets={[asset, other]}
      health={{
        asOf: '2026-10-28T00:00:00.000Z',
        comparedWith: '2026-09-28T00:00:00.000Z',
        bands: { good: 1, watch: 0, poor: 1, critical: 0 },
        items: [
          {
            asset,
            score: 59,
            band: 'poor',
            trend: null,
            mainDriver: { key: 'alerts', driver: '1 critical alert active.' },
          },
        ],
        total: 2,
        limit: 1,
        offset: 0,
      }}
      busy={false}
      perform={perform}
    />
  );
  const tree = screen.getByRole('list', { name: 'Asset tree' });
  expect(tree.children[0]).toHaveTextContent('Health 59 poor');
  expect(tree.children[1]).not.toHaveTextContent('Health');
  expect(
    screen.getByText(/Health badges show the 1 lowest-scoring of 2 assets/)
  ).toBeInTheDocument();
  const show = screen.getByRole('button', { name: 'Show health of Motor one' });
  expect(show).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(show);
  expect(screen.getByText('Breakdown of Motor one')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Hide health of Motor one' })
  ).toHaveAttribute('aria-controls', 'health-asset-one');
  fireEvent.click(
    screen.getByRole('button', { name: 'Show health of Motor two' })
  );
  expect(screen.queryByText('Breakdown of Motor one')).not.toBeInTheDocument();
  expect(screen.getByText('Breakdown of Motor two')).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Hide health of Motor two' })
  );
  expect(screen.queryByText(/Breakdown of/)).not.toBeInTheDocument();
});
it('nests assets, offers only valid parents and moves an asset', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  const site = { ...asset, id: 'site', name: 'Site', version: 1 };
  const line = { ...asset, id: 'line', name: 'Line', parentId: 'site' };
  const press = { ...asset, id: 'press', name: 'Press', parentId: 'line' };
  const orphan = {
    ...asset,
    id: 'orphan',
    name: 'Orphan',
    parentId: 'unloaded',
  };
  render(
    <AssetsSection
      assets={[press, orphan, line, site]}
      busy={false}
      perform={perform}
    />
  );
  const tree = screen.getByRole('list', { name: 'Asset tree' });
  // Top level holds the site and the asset whose parent is not loaded.
  expect(
    Array.from(tree.children).map((item) => item.textContent?.split(' (')[0])
  ).toEqual(['Orphan', 'Site']);
  expect(
    screen.getByRole('list', { name: 'Assets under Line' })
  ).toHaveTextContent('Press');
  const siteParent = screen.getByLabelText('Parent for Site');
  // A site cannot move under itself or anything below it.
  expect(
    Array.from((siteParent as HTMLSelectElement).options).map(
      (option) => option.text
    )
  ).toEqual(['Top level', 'Under Orphan']);
  expect(
    Array.from(
      (screen.getByLabelText('Parent for Orphan') as HTMLSelectElement).options
    ).map((option) => option.text)
  ).toEqual([
    'Top level',
    'Current parent (not loaded)',
    'Under Line',
    'Under Press',
    'Under Site',
  ]);
  fireEvent.change(screen.getByLabelText('Parent for Press'), {
    target: { value: 'site' },
  });
  expect(apiRequest).toHaveBeenCalledWith('/assets/press', {
    method: 'PATCH',
    body: JSON.stringify({ parentId: 'site', version: 3 }),
  });
  fireEvent.change(screen.getByLabelText('Parent for Line'), {
    target: { value: '' },
  });
  expect(apiRequest).toHaveBeenCalledWith('/assets/line', {
    method: 'PATCH',
    body: JSON.stringify({ parentId: null, version: 3 }),
  });
  fireEvent.change(screen.getByLabelText('Asset name'), {
    target: { value: 'Robot' },
  });
  fireEvent.change(screen.getByLabelText('Equipment type'), {
    target: { value: 'Robot' },
  });
  fireEvent.change(screen.getByLabelText('Parent asset'), {
    target: { value: 'line' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Register asset' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      '/assets',
      expect.objectContaining({
        body: JSON.stringify({
          name: 'Robot',
          equipmentType: 'Robot',
          location: '',
          parentId: 'line',
        }),
      })
    )
  );
});
it('creates a work order and exposes only valid transitions', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  const order = {
    id: 'order-one',
    title: 'Inspect motor',
    description: '',
    priority: 'high',
    status: 'open',
    version: 4,
    assetId: null,
    dueAt: null,
    maintenanceType: 'inspection',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  } as WorkOrder;
  const view = render(
    <OrdersSection
      assets={[asset]}
      orders={[order]}
      busy={false}
      perform={perform}
    />
  );
  fireEvent.change(screen.getByLabelText('Work order title'), {
    target: { value: 'Inspect line' },
  });
  fireEvent.change(screen.getByLabelText('Due date and time (your timezone)'), {
    target: { value: '2026-11-10T09:30' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create work order' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      '/work-orders',
      expect.objectContaining({ method: 'POST' })
    )
  );
  const posted = vi
    .mocked(apiRequest)
    .mock.calls.find(([path]) => path === '/work-orders');
  expect(JSON.parse(String(posted?.[1]?.body)).dueAt).toBe(
    new Date('2026-11-10T09:30').toISOString()
  );
  // Classification is an explicit choice so reliability figures stay meaningful.
  expect(JSON.parse(String(posted?.[1]?.body)).maintenanceType).toBeNull();
  expect(screen.getByText('No deadline scheduled')).toBeInTheDocument();
  expect(
    screen.getByText('high priority - open - inspection')
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Complete' })
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Start work' }));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/order-one', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'in_progress', version: 4 }),
  });
  view.rerender(
    <OrdersSection
      assets={[]}
      orders={[
        { ...order, status: 'completed', dueAt: '2026-11-10T08:30:00.000Z' },
      ]}
      busy={true}
      perform={perform}
    />
  );
  expect(screen.getByRole('button', { name: 'Reopen' })).toBeDisabled();
  expect(view.container.querySelector('time')).toHaveAttribute(
    'dateTime',
    '2026-11-10T08:30:00.000Z'
  );
});
it('updates report review using optimistic versions and delegates deletion confirmation', () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  const report = {
    id: 'report-one',
    title: 'Plan',
    summary: 'Fixture',
    status: 'new',
    version: 2,
    kind: 'planning',
    metrics: {},
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  } as ServerReport;
  const onDelete = vi.fn();
  render(
    <ServerReportsSection
      reports={[report]}
      busy={false}
      perform={perform}
      onDelete={onDelete}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));
  expect(apiRequest).toHaveBeenCalledWith('/reports/report-one', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'reviewed', version: 2 }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Delete server report' }));
  expect(onDelete).toHaveBeenCalledWith(report);
  expect(
    vi
      .mocked(apiRequest)
      .mock.calls.some(([, options]) => options?.method === 'DELETE')
  ).toBe(false);
});
it('stores a numeric sample with a replay key and refreshes recent readings', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    items: [
      {
        id: 'reading-one',
        recordedAt: '2026-01-01',
        readings: { temperature: 25 },
      },
    ],
  });
  render(
    <TelemetrySection
      assets={[asset]}
      busy={false}
      perform={perform}
      fail={vi.fn()}
    />
  );
  fireEvent.change(screen.getByLabelText('Telemetry asset'), {
    target: { value: asset.id },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Store sample' }));
  await screen.findByText(/"temperature":25/);
  const call = vi
    .mocked(apiRequest)
    .mock.calls.find(([, options]) => options?.method === 'POST')!;
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({
    batchId: expect.any(String),
    samples: [
      {
        recordedAt: expect.any(String),
        readings: { temperature_celsius: 75, vibration_hz: 0.02 },
      },
    ],
  });
});
it('ignores a stale reading response after selecting another asset', async () => {
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(
    <TelemetrySection
      assets={[asset, { ...asset, id: 'asset-two', name: 'Motor two' }]}
      busy={false}
      perform={perform}
      fail={vi.fn()}
    />
  );
  fireEvent.change(screen.getByLabelText('Telemetry asset'), {
    target: { value: asset.id },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Load 10 recent samples' })
  );
  fireEvent.change(screen.getByLabelText('Telemetry asset'), {
    target: { value: 'asset-two' },
  });
  await act(async () =>
    finish({
      items: [{ id: 'old', recordedAt: 'old timestamp', readings: {} }],
    } as never)
  );
  expect(screen.queryByText(/old timestamp/)).not.toBeInTheDocument();
});
