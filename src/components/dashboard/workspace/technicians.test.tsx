import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { TechniciansSection } from './technicians';
import { apiRequest } from '@/lib/api-client';
import type { Craft, Technician } from '@/server/operations';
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
  { id: 'c1', name: 'Electrical', active: true, technicians: 1, version: 1 },
  { id: 'c2', name: 'Mechanical', active: true, technicians: 2, version: 3 },
  { id: 'c3', name: 'Rigging', active: false, technicians: 1, version: 2 },
] as Craft[];
const ana = {
  id: 't1',
  kind: 'contractor',
  memberId: null,
  name: 'Ana Ruiz',
  crafts: ['Mechanical', 'Rigging'],
  weeklyHours: 37.5,
  active: true,
  openOrders: 3,
  openEstimatedHours: 12.25,
  version: 4,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
} as Technician;
const omar = {
  id: 't2',
  kind: 'member',
  memberId: 'u2',
  name: 'Omar',
  crafts: [],
  weeklyHours: 40,
  active: false,
  openOrders: 1,
  openEstimatedHours: 0,
  version: 2,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-03T00:00:00.000Z',
} as Technician;
const people = [
  { userId: 'u1', name: 'Alice' },
  { userId: 'u2', name: 'Omar' },
  { userId: 'u3', name: 'Zoe' },
];
const show = (canManage: boolean) =>
  render(
    <TechniciansSection
      crafts={crafts}
      technicians={[ana, omar]}
      people={people}
      canManage={canManage}
      busy={false}
      perform={perform}
    />
  );
const checked = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement).checked;

it('shows crafts, technicians and their open work to every role', () => {
  show(false);
  expect(screen.getByText('Electrical: 1 active technician')).toBeVisible();
  expect(
    screen.getByText('Rigging (retired): 1 active technician')
  ).toBeVisible();
  expect(screen.getByText('Ana Ruiz (contractor)')).toBeVisible();
  expect(
    screen.getByText('Mechanical, Rigging - 37.5 h a week available')
  ).toBeVisible();
  expect(
    screen.getByText('3 open work orders, 12.25 h estimated')
  ).toBeVisible();
  expect(screen.getByText('Omar - inactive')).toBeVisible();
  expect(screen.getByText('No crafts - 40 h a week available')).toBeVisible();
  expect(screen.getByText('1 open work order, 0 h estimated')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByLabelText('New craft')).toBeNull();
});

it('says when there is nothing configured yet', () => {
  render(
    <TechniciansSection
      crafts={[]}
      technicians={[]}
      people={[]}
      canManage
      busy={false}
      perform={perform}
    />
  );
  expect(screen.getByText('No crafts yet.')).toBeVisible();
  expect(screen.getByText('No technicians yet.')).toBeVisible();
  expect(
    screen.getByText('Add crafts to say who does which work.')
  ).toBeVisible();
  // Nobody is left to link, so the form asks for a contractor.
  expect(screen.getByLabelText('Contractor name')).toBeRequired();
});

it('adds, retires and reactivates crafts', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  show(true);
  fireEvent.change(screen.getByLabelText('New craft'), {
    target: { value: ' Hydraulics ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add craft' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/crafts', {
      method: 'POST',
      body: JSON.stringify({ name: ' Hydraulics ' }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retire Mechanical' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reactivate Rigging' }));
  await waitFor(() => expect(messages).toHaveLength(3));
  expect(apiRequest).toHaveBeenCalledWith('/crafts/c2', {
    method: 'PATCH',
    body: JSON.stringify({ active: false, version: 3 }),
  });
  expect(apiRequest).toHaveBeenCalledWith('/crafts/c3', {
    method: 'PATCH',
    body: JSON.stringify({ active: true, version: 2 }),
  });
  expect(messages).toEqual([
    'Hydraulics added.',
    'Mechanical retired.',
    'Rigging reactivated.',
  ]);
});

it('links a member who is not yet a technician, with crafts and hours', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...omar, name: 'Alice' });
  show(true);
  const who = screen.getByLabelText(
    'Member or contractor'
  ) as HTMLSelectElement;
  // Omar is already a technician, so only Alice and Zoe can be linked.
  expect(Array.from(who.options).map((option) => option.text)).toEqual([
    'Alice',
    'Zoe',
    'A contractor (enter a name)',
  ]);
  expect(screen.queryByLabelText('Contractor name')).toBeNull();
  // Retired crafts are not offered to someone new.
  expect(screen.queryByLabelText('Rigging')).toBeNull();
  fireEvent.click(screen.getByLabelText('Electrical'));
  fireEvent.change(screen.getByLabelText('Available hours a week'), {
    target: { value: '30' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add technician' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/technicians', {
      method: 'POST',
      body: JSON.stringify({
        memberId: 'u1',
        crafts: ['Electrical'],
        weeklyHours: 30,
      }),
    })
  );
  expect(messages).toEqual(['Alice added as a technician.']);
});

it('adds a contractor by name', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...ana, name: 'Volt Ltd' });
  show(true);
  fireEvent.change(screen.getByLabelText('Member or contractor'), {
    target: { value: 'contractor' },
  });
  fireEvent.change(screen.getByLabelText('Contractor name'), {
    target: { value: 'Volt Ltd' },
  });
  fireEvent.click(screen.getByLabelText('Mechanical'));
  fireEvent.click(screen.getByLabelText('Electrical'));
  fireEvent.click(screen.getByRole('button', { name: 'Add technician' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/technicians', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Volt Ltd',
        crafts: ['Electrical', 'Mechanical'],
        weeklyHours: 40,
      }),
    })
  );
  expect(messages).toEqual(['Volt Ltd added as a technician.']);
});

it("edits a technician's crafts and hours and deactivates or reactivates them", async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  show(true);
  // Ana keeps her retired craft; Omar, who does not hold it, is not offered it.
  expect(checked('Mechanical for Ana Ruiz')).toBe(true);
  expect(checked('Rigging for Ana Ruiz')).toBe(true);
  expect(checked('Electrical for Ana Ruiz')).toBe(false);
  expect(screen.queryByLabelText('Rigging for Omar')).toBeNull();
  fireEvent.click(screen.getByLabelText('Rigging for Ana Ruiz'));
  fireEvent.click(screen.getByLabelText('Electrical for Ana Ruiz'));
  fireEvent.change(
    screen.getByLabelText('Available hours a week for Ana Ruiz'),
    { target: { value: '20' } }
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save Ana Ruiz' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/technicians/t1', {
      method: 'PATCH',
      body: JSON.stringify({
        crafts: ['Electrical', 'Mechanical'],
        weeklyHours: 20,
        version: 4,
      }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate Ana Ruiz' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reactivate Omar' }));
  await waitFor(() => expect(messages).toHaveLength(3));
  expect(apiRequest).toHaveBeenCalledWith('/technicians/t1', {
    method: 'PATCH',
    body: JSON.stringify({ active: false, version: 4 }),
  });
  expect(apiRequest).toHaveBeenCalledWith('/technicians/t2', {
    method: 'PATCH',
    body: JSON.stringify({ active: true, version: 2 }),
  });
  expect(messages).toEqual([
    'Ana Ruiz updated.',
    'Ana Ruiz deactivated.',
    'Omar reactivated.',
  ]);
});
