import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MeterPlansSection } from './meter-plans';
import { apiRequest } from '@/lib/api-client';
import type { Asset, Craft, MeterPlan } from '@/server/operations';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const assets = [
  { id: 'a1', name: 'Compressor', status: 'active' },
  { id: 'a2', name: 'Old press', status: 'retired' },
] as Asset[];
const plan = {
  id: 'p1',
  assetId: 'a1',
  title: 'Change oil',
  metric: 'run_hours',
  interval: 500,
  nextDue: 1120,
  lastValue: 870,
  usedPercent: 50,
  active: true,
  craft: null,
  estimatedHours: null,
  version: 2,
} as MeterPlan;
const crafts = [{ id: 'c1', name: 'Mechanical', active: true }] as Craft[];
const perform = async (run: () => Promise<unknown>) => {
  await run();
};

it('creates a plan for an active asset and pauses an existing one', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <MeterPlansSection
      assets={assets}
      plans={[plan]}
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(
      /Change oil on Compressor: every 500 run_hours, next at 1,120/
    )
  ).toHaveTextContent('Last reading 870 (50% of the interval used).');
  expect(
    Array.from(
      (screen.getByLabelText('Metered asset') as HTMLSelectElement).options
    ).map((option) => option.text)
  ).toEqual(['Compressor']);
  fireEvent.change(screen.getByLabelText('Service task'), {
    target: { value: 'Grease bearings' },
  });
  fireEvent.change(screen.getByLabelText('Counter reading key'), {
    target: { value: 'cycles' },
  });
  fireEvent.change(screen.getByLabelText('Every (counter units)'), {
    target: { value: '2000' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create usage-based plan' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/meter-plans', {
      method: 'POST',
      body: JSON.stringify({
        assetId: 'a1',
        title: 'Grease bearings',
        maintenanceType: 'preventive',
        metric: 'cycles',
        interval: 2000,
        lead: 0,
      }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pause Change oil' }));
  expect(apiRequest).toHaveBeenCalledWith('/meter-plans/p1', {
    method: 'PATCH',
    body: JSON.stringify({ active: false, version: 2 }),
  });
});

it('explains plans without readings and an empty list', () => {
  const { rerender } = render(
    <MeterPlansSection
      assets={assets}
      plans={[{ ...plan, lastValue: null, usedPercent: null, active: false }]}
      busy={false}
      perform={perform}
    />
  );
  expect(screen.getByText(/No reading yet\. Paused\./)).toBeInTheDocument();
  rerender(
    <MeterPlansSection assets={[]} plans={[]} busy={false} perform={perform} />
  );
  expect(screen.getByText('No usage-based plans yet.')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Create usage-based plan' })
  ).toBeDisabled();
});

it('gives generated orders a craft and estimate, on new and existing plans', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  render(
    <MeterPlansSection
      assets={assets}
      plans={[{ ...plan, craft: 'Mechanical', estimatedHours: 4 }]}
      crafts={crafts}
      busy={false}
      perform={perform}
    />
  );
  expect(screen.getByText(/Change oil on Compressor/)).toHaveTextContent(
    'Each order: Mechanical - 4 h estimated.'
  );
  fireEvent.change(screen.getByLabelText('Service task'), {
    target: { value: 'Replace filter' },
  });
  fireEvent.change(screen.getByLabelText('Counter reading key'), {
    target: { value: 'run_hours' },
  });
  fireEvent.change(screen.getByLabelText('Every (counter units)'), {
    target: { value: '250' },
  });
  fireEvent.change(screen.getByLabelText('Service craft'), {
    target: { value: 'Mechanical' },
  });
  fireEvent.change(screen.getByLabelText('Service hours estimate'), {
    target: { value: '0.5' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create usage-based plan' })
  );
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
  expect(
    JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body))
  ).toMatchObject({
    title: 'Replace filter',
    craft: 'Mechanical',
    estimatedHours: 0.5,
  });
  fireEvent.change(screen.getByLabelText('Service craft of Change oil'), {
    target: { value: '' },
  });
  fireEvent.change(screen.getByLabelText('Service hours of Change oil'), {
    target: { value: '6' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save planned work' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenLastCalledWith('/meter-plans/p1', {
      method: 'PATCH',
      body: JSON.stringify({ craft: null, estimatedHours: 6, version: 2 }),
    })
  );
});
