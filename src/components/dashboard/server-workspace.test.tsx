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
    return empty as never;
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
      : (empty as never)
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
        : (empty as never)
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
it('offers spreadsheet imports of what each role may write', async () => {
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
          } as never)
        : (empty as never)
    );
  const options = async () =>
    Array.from(
      ((await screen.findByLabelText('Records to import')) as HTMLSelectElement)
        .options
    ).map((option) => option.text);
  as('owner');
  render(<ServerWorkspace />);
  expect(await options()).toEqual(['Assets', 'Spare parts']);
  cleanup();
  as('technician');
  render(<ServerWorkspace />);
  expect(await options()).toEqual(['Spare parts']);
  cleanup();
  as('viewer');
  render(<ServerWorkspace />);
  expect(await screen.findByText(/as viewer/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Records to import')).not.toBeInTheDocument();
});
it('lets every role analyse spare-parts stock but only writers apply it', async () => {
  const totals = { parts: 1, annualUsageValue: 100 };
  const optimisation = {
    parameters: {
      period: 'month',
      periods: 12,
      until: '2026-10-28T00:00:00.000Z',
    },
    summary: {
      parts: 1,
      recommended: 1,
      noDemand: 0,
      shortHistory: 0,
      changes: 1,
      annualUsageValue: 100,
      classes: { A: totals, B: totals, C: totals },
      matrix: { AX: 1 },
      reorderNeeded: { current: 0, recommended: 0 },
    },
    items: [
      {
        partId: 'p1',
        sku: 'BELT',
        name: 'V-belt',
        unit: 'each',
        abc: 'A',
        xyz: 'X',
        demand: { mean: 4, coefficientOfVariation: 0.2 },
        leadTimeDemand: { model: 'normal', mean: 2 },
        current: { reorderPoint: 1, reorderQuantity: 0, serviceLevel: 0.2 },
        recommended: {
          reorderPoint: 4,
          reorderQuantity: 9,
          serviceLevel: 0.96,
          reorderNeeded: false,
        },
        changes: true,
      },
    ],
    total: 1,
    offset: 0,
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/account/workspace')
        return {
          ...snapshot,
          workspace: { ownerId: 'alice', ownerName: 'Alice', role },
        } as never;
      return (
        path.startsWith('/inventory/optimisation?') ? optimisation : empty
      ) as never;
    });
  const analyse = async () => {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Analyse spare-parts stock' })
    );
    expect(await screen.findByText(/V-belt/)).toBeInTheDocument();
  };
  as('viewer');
  render(<ServerWorkspace />);
  expect(await screen.findByText(/as viewer/)).toBeInTheDocument();
  await analyse();
  expect(screen.queryByLabelText('Apply to BELT')).not.toBeInTheDocument();
  cleanup();
  as('technician');
  render(<ServerWorkspace />);
  expect(await screen.findByText(/as technician/)).toBeInTheDocument();
  await analyse();
  expect(screen.getByLabelText('Apply to BELT')).toBeInTheDocument();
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
