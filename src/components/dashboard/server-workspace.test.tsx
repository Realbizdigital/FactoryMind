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
it('shows crafts and technicians from the snapshot and lets planners manage them', async () => {
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            crafts: {
              items: [
                {
                  id: 'craft-one',
                  name: 'Hydraulics',
                  active: true,
                  technicians: 0,
                  version: 1,
                },
              ],
            },
            technicians: {
              ...empty,
              items: [
                {
                  id: 'technician-one',
                  kind: 'contractor',
                  memberId: null,
                  name: 'Volt Ltd',
                  crafts: [],
                  weeklyHours: 16,
                  active: true,
                  openOrders: 0,
                  openEstimatedHours: 0,
                  version: 1,
                },
              ],
              total: 1,
            },
            people: role === 'planner' ? [{ userId: 'bob', name: 'Bob' }] : [],
          } as never)
        : other(path)
    );
  as('planner');
  render(<ServerWorkspace />);
  expect(await screen.findByText('Volt Ltd (contractor)')).toBeVisible();
  expect(screen.getByText('Hydraulics: 0 active technicians')).toBeVisible();
  expect(
    screen.getByRole('button', { name: 'Retire Hydraulics' })
  ).toBeVisible();
  expect(
    Array.from(
      (screen.getByLabelText('Member or contractor') as HTMLSelectElement)
        .options
    ).map((option) => option.text)
  ).toEqual(['Bob', 'A contractor (enter a name)']);
  cleanup();
  as('technician');
  render(<ServerWorkspace />);
  expect(await screen.findByText('Volt Ltd (contractor)')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Retire Hydraulics' })
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText('New craft')).not.toBeInTheDocument();
});
it("shows the member's own work and lets only roles that edit work orders start it", async () => {
  const assigned = {
    id: 'order-mine',
    assetId: null,
    title: 'Lubricate chain',
    description: '',
    priority: 'medium',
    status: 'open',
    dueAt: null,
    maintenanceType: null,
    assigneeId: 'technician-me',
    assigneeName: 'Bob',
    craft: null,
    estimatedHours: 1,
    version: 1,
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            myWork: {
              ...empty,
              technician: {
                id: 'technician-me',
                kind: 'member',
                memberId: 'bob',
                name: 'Bob',
                crafts: [],
                weeklyHours: 40,
                active: true,
                openOrders: 1,
                openEstimatedHours: 1,
                version: 1,
              },
              items: [assigned],
              total: 1,
            },
          } as never)
        : other(path)
    );
  as('technician');
  render(<ServerWorkspace />);
  expect(
    await screen.findByText(
      '1 open work order assigned to you, 1 h estimated. Most urgent first.'
    )
  ).toBeVisible();
  expect(
    screen.getByRole('button', { name: 'Start Lubricate chain' })
  ).toBeVisible();
  cleanup();
  as('viewer');
  render(<ServerWorkspace />);
  expect(await screen.findByText('Lubricate chain')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Start Lubricate chain' })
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
        : other(path)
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
      return path.startsWith('/inventory/optimisation?')
        ? (optimisation as never)
        : other(path);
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
it('shows the weekly load from the snapshot and offers levelling to roles that edit work', async () => {
  const cell = {
    week: '2026-W44',
    availableHours: 40,
    plannedHours: 12,
    orders: 2,
    overloaded: false,
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            capacity: {
              weeks: [{ week: '2026-W44', startsOn: '2026-10-26' }],
              totals: [cell],
              crafts: [
                {
                  craft: 'Mechanical',
                  active: true,
                  technicians: 1,
                  load: [cell],
                },
              ],
              technicians: [
                {
                  id: 'technician-ana',
                  name: 'Ana',
                  active: true,
                  weeklyHours: 40,
                  crafts: ['Mechanical'],
                  load: [cell],
                },
              ],
              backlog: {
                orders: 0,
                estimatedHours: 0,
                unestimated: 0,
                pastWeek: 0,
                crewWeeks: 0,
                crafts: [],
              },
              later: { orders: 0, estimatedHours: 0 },
              warnings: [],
            },
          } as never)
        : other(path)
    );
  as('technician');
  render(<ServerWorkspace />);
  const board = await screen.findByRole('table', { name: 'Load by craft' });
  expect(board).toHaveTextContent('Mechanical12 / 40 h');
  expect(
    screen.getByRole('button', { name: 'Preview levelling' })
  ).toBeVisible();
  cleanup();
  as('viewer');
  render(<ServerWorkspace />);
  await screen.findByRole('table', { name: 'Load by craft' });
  expect(
    screen.queryByRole('button', { name: 'Preview levelling' })
  ).not.toBeInTheDocument();
});

it('shows SLA targets and order badges from the snapshot and lets planners set targets', async () => {
  const slaTargets = {
    items: ['critical', 'high', 'medium', 'low'].map((priority) => ({
      priority,
      responseHours: priority === 'critical' ? 1 : null,
      resolutionHours: priority === 'critical' ? 4 : null,
      version: priority === 'critical' ? 1 : 0,
      updatedAt: null,
    })),
  };
  const order = {
    id: 'order-sla',
    assetId: null,
    title: 'Boiler trip',
    description: '',
    priority: 'critical',
    status: 'open',
    dueAt: null,
    maintenanceType: 'corrective',
    assigneeId: null,
    assigneeName: null,
    craft: null,
    estimatedHours: null,
    scheduledWeek: null,
    sla: {
      response: {
        targetHours: 1,
        dueAt: '2026-10-28T01:00:00.000Z',
        stoppedAt: null,
        state: 'breached',
        breachedAt: '2026-10-28T01:00:00.000Z',
      },
      resolution: null,
    },
    version: 1,
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            workOrders: { ...empty, items: [order], total: 1 },
            slaTargets,
          } as never)
        : other(path)
    );
  as('planner');
  render(<ServerWorkspace />);
  expect(
    await screen.findByLabelText('Critical response target (hours)')
  ).toHaveValue(1);
  expect(screen.getByText(/^Response breached/)).toBeVisible();
  expect(
    screen.getByRole('button', { name: 'Calculate compliance' })
  ).toBeVisible();
  cleanup();
  as('technician');
  render(<ServerWorkspace />);
  expect(
    await screen.findByText('Critical: start within 1 h, complete within 4 h.')
  ).toBeVisible();
  expect(
    screen.queryByLabelText('Critical response target (hours)')
  ).not.toBeInTheDocument();
});

it('shows permits in force and gives each role the permit actions its scopes allow', async () => {
  const press = {
    id: 'press',
    parentId: null,
    name: 'Press 4',
    equipmentType: 'Press',
    location: '',
    status: 'active',
    version: 1,
  };
  const order = {
    id: 'order-die',
    assetId: 'press',
    title: 'Replace die',
    description: '',
    priority: 'medium',
    status: 'open',
    dueAt: null,
    maintenanceType: null,
    assigneeId: null,
    assigneeName: null,
    craft: null,
    estimatedHours: null,
    scheduledWeek: null,
    sla: { response: null, resolution: null },
    isolation: { required: true, permit: null },
    version: 1,
  };
  const inForce = {
    id: 'ptw-1',
    number: 'PTW-000001',
    workOrderId: 'order-other',
    workOrderTitle: 'Change tooling',
    assetName: 'Press 4',
    issuedAt: '2026-11-01T08:00:00.000Z',
    issuedByName: 'Alice',
    isolated: true,
    isolations: [
      { verified: { by: 'Ana' }, removed: null },
      { verified: { by: 'Ana' }, removed: null },
    ],
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/account/workspace')
        return {
          ...snapshot,
          workspace: { ownerId: 'alice', ownerName: 'Alice', role },
          assets: { ...empty, items: [press], total: 1 },
          workOrders: { ...empty, items: [order], total: 1 },
          permits: { ...empty, items: [inForce], total: 1 },
        } as never;
      if (path === '/assets/press/isolation-procedure')
        return {
          assetId: 'press',
          points: [],
          version: 0,
          updatedAt: null,
        } as never;
      return other(path);
    });
  const expand = async (summary: string) => {
    (await screen.findByText(summary)).closest('details')!.open = true;
  };
  as('planner');
  render(<ServerWorkspace />);
  expect(
    await screen.findByRole('table', { name: 'Permits in force' })
  ).toHaveTextContent('PTW-000001Press 4Not assessedChange tooling');
  await expand('Isolation procedure for Press 4');
  expect(await screen.findByLabelText('Energy type for Press 4')).toBeVisible();
  await expand(
    'Permit to work for Replace die: needed before work starts, none issued'
  );
  expect(
    await screen.findByRole('button', { name: 'Issue permit' })
  ).toBeVisible();
  for (const role of ['technician', 'viewer']) {
    cleanup();
    as(role);
    render(<ServerWorkspace />);
    await expand('Isolation procedure for Press 4');
    expect(
      await screen.findByText(
        'No isolation procedure: work on Press 4 starts without a permit.'
      )
    ).toBeVisible();
    expect(screen.queryByLabelText('Energy type for Press 4')).toBeNull();
    await expand(
      'Permit to work for Replace die: needed before work starts, none issued'
    );
    expect(
      await screen.findByText(
        'A planner issues the permit before this work starts.'
      )
    ).toBeVisible();
  }
});

it('shows the risk matrix from the snapshot and lets only planners assess', async () => {
  const boiler = {
    id: 'boiler',
    parentId: null,
    name: 'Boiler 1',
    equipmentType: 'Boiler',
    location: '',
    status: 'active',
    criticality: null,
    version: 1,
  };
  const scale = [5, 4, 3, 2, 1];
  const criticality = {
    matrix: scale.flatMap((likelihood) =>
      [1, 2, 3, 4, 5].map((consequence) => ({
        likelihood,
        consequence,
        riskScore: likelihood * consequence,
        riskClass: 'C',
        assets: 0,
      }))
    ),
    classes: (['A', 'B', 'C'] as const).map((riskClass, index) => ({
      riskClass,
      minimumRisk: [15, 8, 1][index],
      defaultPriority: ['high', 'medium', 'low'][index],
      assets: 0,
      items: [],
      truncated: false,
    })),
    unassessed: {
      assets: 1,
      truncated: false,
      items: [
        {
          assetId: 'boiler',
          name: 'Boiler 1',
          equipmentType: 'Boiler',
          status: 'active',
          consequence: null,
          likelihood: null,
          riskScore: null,
          assessedAt: null,
        },
      ],
    },
  };
  const as = (role: string) =>
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/account/workspace'
        ? ({
            ...snapshot,
            workspace: { ownerId: 'alice', ownerName: 'Alice', role },
            assets: { ...empty, items: [boiler], total: 1 },
            criticality,
          } as never)
        : other(path)
    );
  as('planner');
  render(<ServerWorkspace />);
  expect(
    await screen.findByText(
      'No asset is assessed yet, so the risk matrix is empty.'
    )
  ).toBeVisible();
  expect(screen.getByText('Not assessed (1)')).toBeVisible();
  expect(
    screen.getByLabelText('Safety consequence for Boiler 1')
  ).toBeInTheDocument();
  cleanup();
  as('technician');
  render(<ServerWorkspace />);
  await screen.findByText('Not assessed (1)');
  expect(
    screen.queryByLabelText('Safety consequence for Boiler 1')
  ).not.toBeInTheDocument();
});
