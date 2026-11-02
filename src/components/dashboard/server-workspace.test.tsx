import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ServerWorkspace } from './server-workspace';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import { saveAnalysis } from '@/lib/analysis-history';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
const report = {
  id: 'report-one',
  title: 'Stored plan fixture',
  summary: 'Summary',
  kind: 'planning',
  status: 'new',
  version: 3,
  metrics: {},
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const empty = { items: [], total: 0, limit: 100, offset: 0 };
const unranked = {
  asOf: '2026-10-28T00:00:00.000Z',
  comparedWith: '2026-09-28T00:00:00.000Z',
  bands: { good: 0, watch: 0, poor: 0, critical: 0 },
  ...empty,
};
/** Answer requests a test does not look at: an empty page or an empty ranking. */
const other = (path: string) =>
  (path.startsWith('/assets/health') ? unranked : empty) as never;
const snapshot = {
  workspace: { ownerId: 'alice', ownerName: 'Alice', role: 'owner' },
  summary: {
    maintenance: {
      overdue: 2,
      critical: 1,
      dueNext24Hours: 3,
      unscheduled: 0,
    },
    assetStatus: { active: 0, maintenance: 0, offline: 0, retired: 0 },
    telemetryHealth: { windowHours: 24, assetsWithoutRecentSamples: 0 },
    alerts: { open: 4, acknowledged: 1, critical: 2 },
    inventory: { belowReorderPoint: 4, toReorder: 3, stockValue: 1200 },
    assets: 0,
    openWorkOrders: 0,
    reports: 1,
    reportsAwaitingReview: 1,
    samplesReceivedLast24Hours: 0,
  },
  assets: empty,
  workOrders: empty,
  reports: { ...empty, items: [report], total: 1 },
  audit: { ...empty, limit: 20 },
  alertRules: empty,
  alerts: empty,
  maintenanceSchedules: {
    ...empty,
    items: [
      {
        id: 'schedule-one',
        assetId: null,
        title: 'Weekly check',
        description: '',
        priority: 'low',
        maintenanceType: 'inspection',
        intervalDays: 7,
        leadDays: 0,
        nextDueAt: '2026-11-01T00:00:00.000Z',
        active: true,
        lastGeneratedAt: null,
        version: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    total: 1,
  },
  parts: empty,
};
beforeEach(() => {
  localStorage.clear();
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/account/workspace') return snapshot as never;
    if (path === '/maintenance-schedules/run')
      return {
        generated: [],
        skippedOccurrences: 2,
        skippedRetiredAssets: 0,
        limited: false,
      } as never;
    return other(path);
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it('renders account totals and refreshes resources on demand', async () => {
  render(<ServerWorkspace />);
  await screen.findByText(report.title);
  expect(screen.getByText('Reports awaiting review')).toBeInTheDocument();
  expect(
    screen.getByText('Overdue work orders').parentElement
  ).toHaveTextContent('2');
  expect(
    screen.getByText('Critical open work orders').parentElement
  ).toHaveTextContent('1');
  expect(
    screen.getByText('Active critical alerts').parentElement
  ).toHaveTextContent('2');
  expect(
    screen.getByText('Unacknowledged alerts').parentElement
  ).toHaveTextContent('4');
  expect(screen.getByText('Parts to reorder').parentElement).toHaveTextContent(
    '3'
  );
  const before = vi.mocked(apiRequest).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh workspace' }));
  // The whole workspace refreshes with one request against the account budget.
  await waitFor(() =>
    expect(vi.mocked(apiRequest).mock.calls.length).toBe(before + 1)
  );
  expect(vi.mocked(apiRequest).mock.calls.at(-1)?.[0]).toBe(
    '/account/workspace'
  );
});
const motor = {
  id: 'motor',
  parentId: null,
  name: 'Motor one',
  equipmentType: 'Motor',
  location: 'Hall 1',
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const fleet = {
  asOf: '2026-10-28T00:00:00.000Z',
  comparedWith: '2026-09-28T00:00:00.000Z',
  bands: { good: 0, watch: 0, poor: 1, critical: 0 },
  items: [
    {
      asset: motor,
      score: 41,
      band: 'poor',
      trend: { previousScore: 80, change: -39, direction: 'worsening' },
      mainDriver: { key: 'backlog', driver: '4 open work orders.' },
    },
  ],
  total: 1,
  limit: 100,
  offset: 0,
};
it('ranks asset health once on load, apart from the snapshot', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/account/workspace')
      return {
        ...snapshot,
        assets: { ...empty, items: [motor], total: 1 },
      } as never;
    if (path === '/assets/health?limit=100') return fleet as never;
    return other(path);
  });
  render(<ServerWorkspace />);
  const tree = await screen.findByRole('list', { name: 'Asset tree' });
  await waitFor(() => expect(tree).toHaveTextContent('Health 41 poor'));
  expect(
    vi
      .mocked(apiRequest)
      .mock.calls.filter(([path]) => path === '/assets/health?limit=100')
  ).toHaveLength(1);
});
it('ranks health again on request and reports a failed ranking', async () => {
  let answer: () => Promise<unknown> = async () => fleet;
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/account/workspace')
      return {
        ...snapshot,
        assets: { ...empty, items: [motor], total: 1 },
      } as never;
    if (path === '/assets/health?limit=100') return (await answer()) as never;
    return other(path);
  });
  render(<ServerWorkspace />);
  const card = (await screen.findByText('Worst assets')).closest(
    'div'
  )!.parentElement!;
  await waitFor(() => expect(card).toHaveTextContent('Motor one'));
  answer = async () => ({
    ...fleet,
    bands: { good: 1, watch: 0, poor: 0, critical: 0 },
    items: [{ ...fleet.items[0], score: 90, band: 'good', mainDriver: null }],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh health' }));
  await waitFor(() =>
    expect(screen.getByRole('list', { name: 'Asset tree' })).toHaveTextContent(
      'Health 90 good'
    )
  );
  answer = async () => {
    throw new Error('Too many requests.');
  };
  fireEvent.click(screen.getByRole('button', { name: 'Refresh health' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Too many requests.'
  );
  expect(screen.getByRole('button', { name: 'Refresh health' })).toBeEnabled();
});
it('reports a health ranking that could not be loaded', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/assets/health?limit=100')
      throw new Error('The health index also needs the alerts:read scope.');
    return path === '/account/workspace' ? (snapshot as never) : other(path);
  });
  render(<ServerWorkspace />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The health index also needs the alerts:read scope.'
  );
});
it('tells members whose workspace they are changing and who changed what', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) =>
    path === '/account/workspace'
      ? ({
          ...snapshot,
          workspace: {
            ownerId: 'alice',
            ownerName: 'Alice',
            role: 'technician',
          },
          audit: {
            ...empty,
            limit: 20,
            items: [
              {
                id: 'event-1',
                event: 'work_order.created',
                createdAt: '2026-10-28T00:00:00.000Z',
                actorName: 'Bob',
              },
            ],
          },
        } as never)
      : other(path)
  );
  render(<ServerWorkspace />);
  expect(await screen.findByText(/You are working in/)).toHaveTextContent(
    "You are working in Alice's workspace as technician."
  );
  expect(screen.getByText(/work_order.created by Bob/)).toBeInTheDocument();
});
it('shows the triage queue from the snapshot and keeps triage from viewers', async () => {
  const open = {
    id: 'request-one',
    number: 'WR-000004',
    assetId: null,
    title: 'Guard loose on saw',
    description: '',
    location: 'Cutting bay',
    urgency: 'urgent',
    status: 'open',
    requestedBy: 'bob',
    requestedByName: 'Bob',
    requestedVia: 'session',
    apiTokenId: null,
    workOrderId: null,
    decisionNote: '',
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    version: 1,
    createdAt: '2026-10-28T00:00:00.000Z',
    updatedAt: '2026-10-28T00:00:00.000Z',
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            workRequests: { ...empty, items: [open], total: 1 },
          } as never)
        : other(path)
    );
  as('planner');
  render(<ServerWorkspace />);
  expect(
    await screen.findByText('WR-000004: Guard loose on saw')
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Accept WR-000004' })
  ).toBeInTheDocument();
  cleanup();
  as('viewer');
  render(<ServerWorkspace />);
  expect(
    await screen.findByText('WR-000004: Guard loose on saw')
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Report problem' })).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Accept WR-000004' })
  ).not.toBeInTheDocument();
});
it('offers sign-in after an expired session instead of pretending records are empty', async () => {
  vi.mocked(apiRequest).mockRejectedValue(
    new BackendRequestError('Sign in again.', 401)
  );
  render(<ServerWorkspace />);
  expect(
    await screen.findByRole('link', {
      name: 'Sign in to open your server workspace',
    })
  ).toHaveAttribute('href', '/dashboard/account');
  expect(
    screen.queryByRole('button', { name: 'Register asset' })
  ).not.toBeInTheDocument();
});
it('refuses empty imports and explicitly copies valid browser reports without deleting originals', async () => {
  render(<ServerWorkspace />);
  await screen.findByText(report.title);
  fireEvent.click(
    screen.getByRole('button', { name: 'Copy browser reports to my account' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'There are no browser reports to import.'
  );
  saveAnalysis(localStorage, {
    kind: 'planning',
    title: 'Local plan',
    summary: 'Local fixture',
    metrics: {},
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Copy browser reports to my account' })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Browser reports copied'
  );
  expect(apiRequest).toHaveBeenCalledWith(
    '/reports/import',
    expect.objectContaining({ method: 'POST' })
  );
  expect(localStorage.getItem('factorymind.history.v1')).toContain(
    'Local plan'
  );
});
it('requires confirmation and submits the current report version for deletion', async () => {
  render(<ServerWorkspace />);
  await screen.findByText(report.title);
  fireEvent.click(screen.getByRole('button', { name: 'Delete server report' }));
  expect(
    vi
      .mocked(apiRequest)
      .mock.calls.some(([, options]) => options?.method === 'DELETE')
  ).toBe(false);
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm permanent deletion' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/reports/report-one', {
      method: 'DELETE',
      body: JSON.stringify({ version: 3 }),
    })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Server report deleted.'
  );
});
it('shows server conflicts while preserving the displayed report', async () => {
  render(<ServerWorkspace />);
  await screen.findByText(report.title);
  vi.mocked(apiRequest).mockRejectedValue(
    new BackendRequestError('Reload before editing.', 409)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Reload before editing.'
  );
  expect(screen.getByText(report.title)).toBeInTheDocument();
});
it('reports schedule generation results after refreshing', async () => {
  render(<ServerWorkspace />);
  await screen.findByText('Weekly check');
  fireEvent.click(
    screen.getByRole('button', { name: 'Generate due work orders' })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    '0 work orders generated. 2 missed occurrences were skipped.'
  );
});
