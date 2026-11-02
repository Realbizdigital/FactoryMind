import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { describeRun, parseChecklist, SchedulesSection } from './schedules';
import { apiRequest } from '@/lib/api-client';
import type { Asset, Craft, MaintenanceSchedule } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const asset = { id: 'press', name: 'Press 2' } as Asset;
const crafts = [
  { id: 'c1', name: 'Mechanical', active: true },
  { id: 'c2', name: 'Rigging', active: false },
] as Craft[];
const schedule: MaintenanceSchedule = {
  id: 'schedule-one',
  assetId: 'press',
  title: 'Grease press',
  description: '',
  priority: 'medium',
  maintenanceType: 'preventive',
  intervalDays: 30,
  leadDays: 3,
  nextDueAt: '2026-11-30T08:00:00.000Z',
  active: true,
  lastGeneratedAt: null,
  checklist: [],
  craft: null,
  estimatedHours: null,
  version: 5,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};
const messages: string[] = [];
const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
function view(schedules = [schedule]) {
  messages.length = 0;
  render(
    <SchedulesSection
      assets={[asset]}
      schedules={schedules}
      crafts={crafts}
      busy={false}
      perform={perform}
    />
  );
}
it('summarizes generation results in plain language', () => {
  expect(
    describeRun({
      generated: [],
      skippedOccurrences: 0,
      skippedRetiredAssets: 0,
      limited: false,
    })
  ).toBe('0 work orders generated.');
  expect(
    describeRun({
      generated: [{ scheduleId: 'a', workOrderId: 'b', dueAt: 'c' }],
      skippedOccurrences: 1,
      skippedRetiredAssets: 1,
      limited: true,
    })
  ).toBe(
    '1 work order generated. 1 missed occurrence was skipped. 1 schedule for retired assets did not run. The account work-order limit stopped generation.'
  );
  expect(
    describeRun({
      generated: [],
      skippedOccurrences: 3,
      skippedRetiredAssets: 2,
      limited: false,
    })
  ).toBe(
    '0 work orders generated. 3 missed occurrences were skipped. 2 schedules for retired assets did not run.'
  );
});
it('creates a schedule from the planned task fields', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  view([]);
  expect(screen.getByText('No maintenance schedules yet.')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Generate due work orders' })
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Planned task'), {
    target: { value: 'Inspect belts' },
  });
  fireEvent.change(screen.getByLabelText('Scheduled asset'), {
    target: { value: 'press' },
  });
  fireEvent.change(screen.getByLabelText('Planned work type'), {
    target: { value: 'inspection' },
  });
  fireEvent.change(screen.getByLabelText('Repeat every (days)'), {
    target: { value: '14' },
  });
  fireEvent.change(screen.getByLabelText('Open this many days early'), {
    target: { value: '2' },
  });
  fireEvent.change(screen.getByLabelText('First due (your timezone)'), {
    target: { value: '2026-11-15T07:30' },
  });
  fireEvent.change(screen.getByLabelText('Planned priority'), {
    target: { value: 'high' },
  });
  fireEvent.change(
    screen.getByLabelText(
      'Checklist steps (one per line; start with ? if optional)'
    ),
    { target: { value: 'Check belts\n\n? Photograph wear' } }
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/maintenance-schedules', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Inspect belts',
        assetId: 'press',
        maintenanceType: 'inspection',
        priority: 'high',
        intervalDays: 14,
        leadDays: 2,
        firstDueAt: new Date('2026-11-15T07:30').toISOString(),
        checklist: [
          { description: 'Check belts', required: true },
          { description: 'Photograph wear', required: false },
        ],
      }),
    })
  );
  expect(messages).toEqual(['Maintenance schedule created.']);
});
it('runs generation, pauses, resumes and deletes with current versions', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) =>
    path === '/maintenance-schedules/run'
      ? ({
          generated: [{ scheduleId: 'a', workOrderId: 'b', dueAt: 'c' }],
          skippedOccurrences: 0,
          skippedRetiredAssets: 0,
          limited: false,
        } as never)
      : ({} as never)
  );
  view([
    schedule,
    {
      ...schedule,
      id: 'schedule-two',
      title: 'Daily check',
      assetId: null,
      intervalDays: 1,
      leadDays: 1,
      active: false,
    },
  ]);
  expect(
    screen.getByText(/preventive every 30 days on Press 2\. Next due/)
  ).toHaveTextContent('opened 3 days early.');
  expect(
    screen.getByText(/every 1 day on no specific asset\. Paused; next due/)
  ).toHaveTextContent('opened 1 day early.');
  fireEvent.click(
    screen.getByRole('button', { name: 'Generate due work orders' })
  );
  await waitFor(() => expect(messages).toContain('1 work order generated.'));
  fireEvent.click(screen.getByRole('button', { name: 'Pause Grease press' }));
  fireEvent.click(screen.getByRole('button', { name: 'Resume Daily check' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete Grease press' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      '/maintenance-schedules/schedule-one',
      { method: 'DELETE', body: JSON.stringify({ version: 5 }) }
    )
  );
  expect(apiRequest).toHaveBeenCalledWith(
    '/maintenance-schedules/schedule-one',
    {
      method: 'PATCH',
      body: JSON.stringify({ active: false, version: 5 }),
    }
  );
  expect(apiRequest).toHaveBeenCalledWith(
    '/maintenance-schedules/schedule-two',
    {
      method: 'PATCH',
      body: JSON.stringify({ active: true, version: 5 }),
    }
  );
  expect(messages).toEqual(
    expect.arrayContaining([
      'Schedule paused.',
      'Schedule resumed.',
      'Schedule deleted. Its generated work orders remain.',
    ])
  );
});
it('names unlisted assets', () => {
  view([{ ...schedule, assetId: 'gone' }]);
  expect(screen.getByText(/on an unlisted asset/)).toBeInTheDocument();
});

it('parses checklist templates with optional steps', () => {
  expect(parseChecklist(' One \n?Two\n? \n\nThree')).toEqual([
    { description: 'One', required: true },
    { description: 'Two', required: false },
    { description: 'Three', required: true },
  ]);
  expect(parseChecklist('')).toEqual([]);
});
it('shows how many checklist steps a schedule carries', () => {
  view([
    { ...schedule, checklist: [{ description: 'Check', required: true }] },
  ]);
  expect(screen.getByText(/1 checklist step\./)).toBeInTheDocument();
  cleanup();
  view([
    {
      ...schedule,
      checklist: [
        { description: 'A', required: true },
        { description: 'B', required: false },
      ],
    },
  ]);
  expect(screen.getByText(/2 checklist steps\./)).toBeInTheDocument();
});
it('gives generated orders a craft and estimate, on new and existing schedules', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  view([{ ...schedule, craft: 'Rigging', estimatedHours: 1.5 }]);
  expect(
    screen.getByText(/preventive every 30 days on Press 2/)
  ).toHaveTextContent('Each order: Rigging - 1.5 h estimated.');
  // Retired crafts are not offered for new schedules.
  expect(
    Array.from(
      (screen.getByLabelText('Planned craft') as HTMLSelectElement).options
    ).map((option) => option.text)
  ).toEqual(['No particular craft', 'Mechanical']);
  fireEvent.change(screen.getByLabelText('Planned task'), {
    target: { value: 'Align shafts' },
  });
  fireEvent.change(screen.getByLabelText('Repeat every (days)'), {
    target: { value: '90' },
  });
  fireEvent.change(screen.getByLabelText('First due (your timezone)'), {
    target: { value: '2026-12-01T07:00' },
  });
  fireEvent.change(screen.getByLabelText('Planned craft'), {
    target: { value: 'Mechanical' },
  });
  fireEvent.change(screen.getByLabelText('Planned hours per order'), {
    target: { value: '3' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
  expect(
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body))
  ).toMatchObject({
    title: 'Align shafts',
    craft: 'Mechanical',
    estimatedHours: 3,
  });
  // The schedule's retired craft stays selectable where it is set.
  expect(
    Array.from(
      (
        screen.getByLabelText(
          'Planned craft of Grease press'
        ) as HTMLSelectElement
      ).options
    ).map((option) => option.text)
  ).toEqual(['No particular craft', 'Mechanical', 'Rigging (retired)']);
  expect(screen.getByLabelText('Planned craft of Grease press')).toHaveValue(
    'Rigging'
  );
  fireEvent.change(screen.getByLabelText('Planned hours of Grease press'), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save planned work' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenLastCalledWith(
      '/maintenance-schedules/schedule-one',
      {
        method: 'PATCH',
        body: JSON.stringify({
          craft: 'Rigging',
          estimatedHours: null,
          version: 5,
        }),
      }
    )
  );
  expect(messages).toContain(
    'Planned work saved. New work orders will use it.'
  );
});
