import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { OrdersSection } from './work-orders';
import { MyWorkSection } from './my-work';
import { apiRequest } from '@/lib/api-client';
import type { Asset, Craft, Technician, WorkOrder } from '@/server/operations';
import type { WorkspaceSnapshot } from '@/server/workspace-snapshot';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
let messages: string[];
const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
beforeEach(() => {
  messages = [];
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const crafts = [
  { id: 'c1', name: 'Electrical', active: true },
  { id: 'c2', name: 'Mechanical', active: true },
  { id: 'c3', name: 'Rigging', active: false },
] as Craft[];
const technician = (fields: Partial<Technician>) =>
  ({
    kind: 'contractor',
    memberId: null,
    crafts: [],
    weeklyHours: 40,
    active: true,
    openOrders: 0,
    openEstimatedHours: 0,
    version: 1,
    ...fields,
  }) as Technician;
const ana = technician({
  id: 't1',
  name: 'Ana Ruiz',
  crafts: ['Mechanical', 'Rigging'],
});
const volt = technician({ id: 't2', name: 'Volt Ltd' });
const gone = technician({ id: 't3', name: 'Omar', active: false });
const order = {
  id: 'o1',
  assetId: 'a1',
  title: 'Swap bearing',
  description: '',
  priority: 'high',
  status: 'open',
  dueAt: null,
  maintenanceType: null,
  assigneeId: 't3',
  assigneeName: 'Omar',
  craft: 'Rigging',
  estimatedHours: 2.5,
  scheduledWeek: '2026-W45',
  version: 6,
} as unknown as WorkOrder;
const assets = [{ id: 'a1', name: 'Press 4' }] as Asset[];
const options = (label: string) =>
  Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map(
    (option) => option.text
  );

it('creates a work order assigned to an active technician with a craft and estimate', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <OrdersSection
      assets={[]}
      orders={[]}
      technicians={[ana, volt, gone]}
      crafts={crafts}
      busy={false}
      perform={perform}
    />
  );
  expect(options('Assign to')).toEqual([
    'Unassigned',
    'Ana Ruiz (Mechanical, Rigging)',
    'Volt Ltd',
  ]);
  expect(options('Craft needed')).toEqual([
    'No particular craft',
    'Electrical',
    'Mechanical',
  ]);
  fireEvent.change(screen.getByLabelText('Work order title'), {
    target: { value: 'Replace belt' },
  });
  fireEvent.change(screen.getByLabelText('Assign to'), {
    target: { value: 't1' },
  });
  fireEvent.change(screen.getByLabelText('Craft needed'), {
    target: { value: 'Mechanical' },
  });
  fireEvent.change(screen.getByLabelText('Estimated hours'), {
    target: { value: '1.5' },
  });
  fireEvent.change(screen.getByLabelText('Scheduled week'), {
    target: { value: '2026-W47' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create work order' }));
  await waitFor(() => expect(messages).toEqual(['Work order created.']));
  expect(
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body))
  ).toMatchObject({
    title: 'Replace belt',
    assigneeId: 't1',
    craft: 'Mechanical',
    estimatedHours: 1.5,
    scheduledWeek: '2026-W47',
  });
});

it('creates an unassigned order without a craft or estimate by default', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <OrdersSection assets={[]} orders={[]} busy={false} perform={perform} />
  );
  expect(options('Assign to')).toEqual(['Unassigned']);
  fireEvent.change(screen.getByLabelText('Work order title'), {
    target: { value: 'Sweep' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create work order' }));
  await waitFor(() => expect(messages).toHaveLength(1));
  expect(
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body))
  ).toMatchObject({
    assigneeId: null,
    craft: null,
    estimatedHours: null,
    scheduledWeek: null,
  });
});

it("shows and changes an order's assignment, keeping inactive and retired values", async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <OrdersSection
      assets={[]}
      orders={[order]}
      technicians={[ana, volt, gone]}
      crafts={crafts}
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(
      'Assigned to Omar - Rigging - 2.5 h estimated - week 2026-W45'
    )
  ).toBeVisible();
  expect(options('Assignee for Swap bearing')).toEqual([
    'Unassigned',
    'Ana Ruiz (Mechanical, Rigging)',
    'Volt Ltd',
    'Omar - inactive',
  ]);
  expect(options('Craft for Swap bearing')).toEqual([
    'No particular craft',
    'Electrical',
    'Mechanical',
    'Rigging (retired)',
  ]);
  expect(
    (screen.getByLabelText('Assignee for Swap bearing') as HTMLSelectElement)
      .value
  ).toBe('t3');
  fireEvent.change(screen.getByLabelText('Assignee for Swap bearing'), {
    target: { value: 't1' },
  });
  fireEvent.change(screen.getByLabelText('Estimated hours for Swap bearing'), {
    target: { value: '' },
  });
  expect(screen.getByLabelText('Scheduled week for Swap bearing')).toHaveValue(
    '2026-W45'
  );
  fireEvent.change(screen.getByLabelText('Scheduled week for Swap bearing'), {
    target: { value: '2026-W46' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/work-orders/o1', {
      method: 'PATCH',
      body: JSON.stringify({
        assigneeId: 't1',
        craft: 'Rigging',
        estimatedHours: null,
        scheduledWeek: '2026-W46',
        version: 6,
      }),
    })
  );
  expect(messages).toEqual(['Assignment saved.']);
});

it('summarises an unassigned order', () => {
  render(
    <OrdersSection
      assets={[]}
      orders={[
        {
          ...order,
          assigneeId: null,
          assigneeName: null,
          craft: null,
          estimatedHours: null,
          scheduledWeek: null,
        },
      ]}
      busy={false}
      perform={perform}
    />
  );
  expect(screen.getByText('Unassigned', { selector: 'p' })).toBeVisible();
});

const work = (
  fields: Partial<WorkspaceSnapshot['myWork']> = {}
): WorkspaceSnapshot['myWork'] =>
  ({
    technician: {
      ...ana,
      openOrders: 2,
      openEstimatedHours: 2.5,
    },
    items: [
      order,
      {
        ...order,
        id: 'o2',
        assetId: null,
        title: 'Check guard',
        priority: 'low',
        status: 'in_progress',
        dueAt: '2026-11-05T09:00:00.000Z',
        craft: null,
        estimatedHours: null,
        scheduledWeek: null,
        version: 2,
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
    ...fields,
  }) as WorkspaceSnapshot['myWork'];

it('lists my open work and starts or completes it', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  const view = render(
    <MyWorkSection
      work={work()}
      assets={assets}
      canWork
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(
      '2 open work orders assigned to you, 2.5 h estimated. Most urgent first.'
    )
  ).toBeVisible();
  expect(
    screen.getByText(
      'high priority - open - Press 4 - Rigging - 2.5 h estimated - week 2026-W45'
    )
  ).toBeVisible();
  expect(screen.getByText('No deadline')).toBeVisible();
  expect(screen.getByText('low priority - in progress')).toBeVisible();
  expect(view.container.querySelector('time')).toHaveAttribute(
    'dateTime',
    '2026-11-05T09:00:00.000Z'
  );
  expect(screen.queryByRole('note')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Start Swap bearing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Complete Check guard' }));
  await waitFor(() => expect(messages).toHaveLength(2));
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/o1', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'in_progress', version: 6 }),
  });
  expect(apiRequest).toHaveBeenCalledWith('/work-orders/o2', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'completed', version: 2 }),
  });
  expect(messages).toEqual([
    'Work started on Swap bearing.',
    'Check guard completed.',
  ]);
});

it('lets viewers read their work, flags an inactive record and a longer queue', () => {
  render(
    <MyWorkSection
      work={work({
        technician: {
          ...ana,
          active: false,
          openOrders: 1,
          openEstimatedHours: 0,
        },
        items: [order],
        total: 101,
      })}
      assets={assets}
      canWork={false}
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(/^1 open work order assigned to you, 0 h estimated/)
  ).toBeVisible();
  expect(screen.getByRole('note')).toHaveTextContent(
    'Your technician record is inactive'
  );
  expect(screen.getByText(/Showing the first 1 of 101/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it('says in my queue whether isolated work can start yet', () => {
  render(
    <MyWorkSection
      work={work({
        items: [
          {
            ...order,
            isolation: { required: true, permit: null },
          } as WorkOrder,
          {
            ...order,
            id: 'o3',
            title: 'Change die',
            status: 'in_progress',
            isolation: {
              required: true,
              permit: {
                id: 'ptw-1',
                number: 'PTW-000001',
                status: 'issued',
                isolated: true,
                restored: false,
              },
            },
          } as WorkOrder,
        ],
      })}
      assets={assets}
      canWork
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText('Permit to work: needed before work starts, none issued')
  ).toBeVisible();
  expect(
    screen.getByText('Permit to work: PTW-000001 in force, isolated')
  ).toBeVisible();
});

it('explains when there is nothing to do or the member is not a technician', () => {
  const view = render(
    <MyWorkSection
      work={work({ items: [], total: 0 })}
      assets={assets}
      canWork
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText('Nothing is assigned to you right now.')
  ).toBeVisible();
  view.rerender(
    <MyWorkSection
      work={work({ technician: null, items: [], total: 0 })}
      assets={assets}
      canWork
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(/You are not set up as a technician in this workspace/)
  ).toBeVisible();
  view.rerender(
    <MyWorkSection
      work={null}
      assets={assets}
      canWork
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(/You are not set up as a technician in this workspace/)
  ).toBeVisible();
});
