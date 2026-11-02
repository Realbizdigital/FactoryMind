import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { CapacitySection, describeLevelling } from './capacity';
import { apiRequest } from '@/lib/api-client';
import type {
  CapacityCell,
  CapacityReport,
  LevelResult,
} from '@/server/operations';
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

const weeks = ['2026-W44', '2026-W45'];
const load = (...values: [number | null, number, boolean?][]): CapacityCell[] =>
  values.map(([availableHours, plannedHours, overloaded = false], index) => ({
    week: weeks[index],
    availableHours,
    plannedHours,
    orders: plannedHours ? 1 : 0,
    overloaded,
  }));
const warning = (message: string, week: string | null = null) => ({
  code: 'craft_overloaded' as const,
  week,
  craft: message,
  technicianId: null,
  message,
});
const report: CapacityReport = {
  weeks: [
    { week: '2026-W44', startsOn: '2026-10-26' },
    { week: '2026-W45', startsOn: '2026-11-02' },
  ],
  totals: load([90, 67], [90, 10]),
  crafts: [
    {
      craft: 'Mechanical',
      active: true,
      technicians: 2,
      load: load([55, 62, true], [55, 10]),
    },
    {
      craft: 'Rigging',
      active: false,
      technicians: 0,
      load: load([0, 0], [0, 0]),
    },
    {
      craft: null,
      active: true,
      technicians: 3,
      load: load([null, 5], [null, 0]),
    },
  ],
  technicians: [
    {
      id: 't1',
      name: 'Ana',
      active: true,
      weeklyHours: 40,
      crafts: ['Mechanical'],
      load: load([40, 30], [40, 0]),
    },
    {
      id: 't2',
      name: 'Omar',
      active: false,
      weeklyHours: 38,
      crafts: ['Mechanical'],
      load: load([0, 3, true], [0, 0]),
    },
  ],
  backlog: {
    orders: 3,
    estimatedHours: 12,
    unestimated: 1,
    pastWeek: 1,
    crewWeeks: 0.1,
    crafts: [
      { craft: 'Mechanical', orders: 2, estimatedHours: 12, crewWeeks: 0.2 },
      { craft: null, orders: 1, estimatedHours: 0, crewWeeks: null },
    ],
  },
  later: { orders: 1, estimatedHours: 6 },
  warnings: Array.from({ length: 10 }, (_, index) =>
    warning(`Warning ${index + 1}`, weeks[index % 2])
  ),
};
const proposal: LevelResult = {
  applied: false,
  planId: 'a'.repeat(64),
  weeks,
  changes: [
    {
      workOrderId: 'o1',
      title: 'Swap bearing',
      priority: 'high',
      riskClass: 'A',
      craft: 'Mechanical',
      assigneeId: null,
      estimatedHours: 7,
      dueAt: null,
      fromWeek: '2026-W44',
      toWeek: '2026-W45',
      late: false,
      version: 3,
    },
    {
      workOrderId: 'o2',
      title: 'Fix guard',
      priority: 'medium',
      riskClass: null,
      craft: null,
      assigneeId: null,
      estimatedHours: 2,
      dueAt: '2026-10-20T00:00:00.000Z',
      fromWeek: null,
      toWeek: '2026-W44',
      late: true,
      version: 1,
    },
  ],
  unplaced: [
    {
      workOrderId: 'o3',
      title: 'Rebuild gearbox',
      priority: 'low',
      riskClass: null,
      craft: 'Mechanical',
      estimatedHours: 80,
      dueAt: null,
      week: null,
      reason: 'too_large',
    },
    {
      workOrderId: 'o4',
      title: 'Paint rails',
      priority: 'low',
      riskClass: 'C',
      craft: null,
      estimatedHours: 4,
      dueAt: null,
      week: '2026-W44',
      reason: 'no_room',
    },
  ],
  late: 1,
  skipped: { unestimated: 0, inactiveAssignee: 0, overLimit: 0 },
  capacity: {
    ...report,
    crafts: [
      {
        craft: 'Mechanical',
        active: true,
        technicians: 2,
        load: load([55, 55], [55, 17]),
      },
    ],
  },
};
const view = (capacity: CapacityReport | null, canLevel = true) =>
  render(
    <CapacitySection
      capacity={capacity}
      canLevel={canLevel}
      busy={false}
      perform={perform}
    />
  );
const rows = (caption: string) =>
  within(screen.getByRole('table', { name: caption }))
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    );

it('shows each craft, technician and the crew against the work of each week', () => {
  view(report, false);
  const crafts = screen.getByRole('table', { name: 'Load by craft' });
  expect(
    within(crafts)
      .getAllByRole('rowheader')
      .map((cell) => cell.textContent)
  ).toEqual([
    'Mechanical',
    'Rigging (retired)',
    'No particular craft',
    'Whole crew',
  ]);
  expect(within(crafts).getByTitle('2026-W45')).toHaveTextContent('W45');
  expect(rows('Load by craft')).toEqual([
    ['62 / 55 hover by 7 h', '10 / 55 h'],
    ['0 / 0 h', '0 / 0 h'],
    ['5 h', '0 h'],
    ['67 / 90 h', '10 / 90 h'],
  ]);
  expect(rows('Load by technician')).toEqual([
    ['30 / 40 h', '0 / 40 h'],
    ['3 / 0 hover by 3 h', '0 / 0 h'],
  ]);
  expect(screen.getByText('Omar (inactive)')).toBeVisible();
  expect(
    screen.getByText(/^Unscheduled backlog: 3 open orders, 12 h estimated/)
  ).toHaveTextContent(
    'Unscheduled backlog: 3 open orders, 12 h estimated, 0.1 crew-weeks. Mechanical: 12 h (0.2 weeks); No particular craft: 0 h, no capacity. 1 order (6 h) is scheduled after these weeks.'
  );
  expect(
    screen.getAllByRole('listitem').map((item) => item.textContent)
  ).toEqual(Array.from({ length: 8 }, (_, index) => `Warning ${index + 1}`));
  expect(screen.getByText('2 more warnings.')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Preview levelling' })
  ).not.toBeInTheDocument();
});

it('explains an empty crew and a quiet board', () => {
  view({
    ...report,
    technicians: [],
    backlog: { ...report.backlog, orders: 1, crewWeeks: null, crafts: [] },
    later: { orders: 0, estimatedHours: 0 },
    warnings: [],
  });
  expect(screen.getByText(/No technician has hours yet/)).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByText(/^Unscheduled backlog/)).toHaveTextContent(
    'Unscheduled backlog: 1 open order, 12 h estimated.'
  );
  expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
});

it('previews levelling, then applies exactly that proposal', async () => {
  vi.mocked(apiRequest).mockImplementation(async (_path, init) =>
    JSON.parse(String(init?.body)).apply
      ? ({ ...proposal, applied: true } as never)
      : (proposal as never)
  );
  view(report);
  fireEvent.change(screen.getByLabelText('Weeks to level'), {
    target: { value: '2' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Preview levelling' }));
  expect(
    await screen.findByText(
      '2 work orders would move. 2 orders could not be placed. 1 order lands after its due week.'
    )
  ).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith('/planning/schedule/level', {
    method: 'POST',
    body: JSON.stringify({ weeks: 2 }),
  });
  expect(
    screen.getByText(
      'Swap bearing (high, class A asset, 7 h): 2026-W44 to 2026-W45'
    )
  ).toBeVisible();
  expect(
    screen.getByText(
      'Fix guard (medium, 2 h): no week to 2026-W44, after its due week'
    )
  ).toBeVisible();
  expect(
    screen.getByText(
      'Rebuild gearbox (80 h): more hours than its craft, assignee or the crew has in a week'
    )
  ).toBeVisible();
  expect(
    screen.getByText(
      'Paint rails (4 h): more urgent work fills every week it could use'
    )
  ).toBeVisible();
  expect(rows('Load by craft after levelling')[0]).toEqual([
    '55 / 55 h',
    '17 / 55 h',
  ]);
  fireEvent.click(
    screen.getByRole('button', { name: 'Apply levelled schedule' })
  );
  await waitFor(() =>
    expect(messages).toEqual([
      '2 work orders moved. 2 orders could not be placed. 1 order lands after its due week.',
    ])
  );
  expect(apiRequest).toHaveBeenLastCalledWith('/planning/schedule/level', {
    method: 'POST',
    body: JSON.stringify({ weeks: 2, apply: true, planId: 'a'.repeat(64) }),
  });
});

it('drops a proposal when the board refreshes or the horizon changes', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    ...proposal,
    changes: [],
    unplaced: [],
    late: 0,
  } as never);
  const { rerender } = view(report);
  fireEvent.click(screen.getByRole('button', { name: 'Preview levelling' }));
  expect(
    await screen.findByText('Every levelled order already fits its week.')
  ).toBeVisible();
  expect(
    screen.getByRole('button', { name: 'Apply levelled schedule' })
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Weeks to level'), {
    target: { value: '6' },
  });
  expect(
    screen.queryByText('Every levelled order already fits its week.')
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Preview levelling' }));
  await screen.findByText('Every levelled order already fits its week.');
  rerender(
    <CapacitySection
      capacity={{ ...report }}
      canLevel
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.queryByText('Every levelled order already fits its week.')
  ).not.toBeInTheDocument();
});

it('reports a proposal that could not load', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new Error('Request budget exhausted.')
  );
  view(null);
  expect(
    screen.queryByRole('table', { name: 'Load by craft' })
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Preview levelling' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Request budget exhausted.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  fireEvent.click(screen.getByRole('button', { name: 'Preview levelling' }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The levelling proposal could not load.'
    )
  );
});

it('describes what levelling left alone', () => {
  expect(
    describeLevelling({
      ...proposal,
      applied: true,
      changes: proposal.changes.slice(0, 1),
      unplaced: proposal.unplaced.slice(0, 1),
      late: 2,
      skipped: { unestimated: 1, inactiveAssignee: 2, overLimit: 1 },
    })
  ).toBe(
    '1 work order moved. 1 order could not be placed. 2 orders land after their due weeks. 1 order without an estimate stays where it is. 2 orders assigned to inactive technicians stay where they are. 1 less urgent order waits for the next run.'
  );
  expect(
    describeLevelling({
      ...proposal,
      changes: [],
      unplaced: [],
      late: 0,
      skipped: { unestimated: 3, inactiveAssignee: 1, overLimit: 4 },
    })
  ).toBe(
    'Every levelled order already fits its week. 3 orders without an estimate stay where they are. 1 order assigned to inactive technicians stays where it is. 4 less urgent orders wait for the next run.'
  );
});
