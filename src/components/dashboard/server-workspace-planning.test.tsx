import { cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ServerWorkspace } from './server-workspace';
import { apiRequest } from '@/lib/api-client';
import {
  empty,
  mockWorkspaceSnapshot,
  other,
  snapshot,
} from './server-workspace.fixtures';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));

mockWorkspaceSnapshot();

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
