import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
