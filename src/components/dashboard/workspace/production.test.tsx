import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { parseDowntimeReasons, ProductionSection } from './production';
import { apiRequest } from '@/lib/api-client';
import type { Asset, ProductionRun } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const assets = [
  { id: 'press', name: 'Press 1', status: 'active' },
  { id: 'old', name: 'Old press', status: 'retired' },
] as Asset[];
const run = {
  id: 'run-one',
  assetId: 'press',
  startedAt: '2026-10-30T06:00:00.000Z',
  endedAt: '2026-10-30T14:00:00.000Z',
  plannedMinutes: 480,
  downtimeMinutes: 60,
  downtimeReasons: [],
  idealCycleSeconds: 30,
  totalCount: 700,
  goodCount: 665,
  notes: '',
  version: 3,
  createdAt: '2026-10-30T14:00:00.000Z',
  updatedAt: '2026-10-30T14:00:00.000Z',
  oee: {
    plannedMinutes: 480,
    runMinutes: 420,
    fullyProductiveMinutes: 332.5,
    totalCount: 700,
    goodCount: 665,
    availabilityPercent: 87.5,
    performancePercent: null,
    qualityPercent: 95,
    oeePercent: 69.27,
    losses: {
      availabilityMinutes: 60,
      performanceMinutes: 70,
      qualityMinutes: 17.5,
    },
  },
} as ProductionRun;
const messages: string[] = [];
const errors: string[] = [];
const perform: Perform = async (action, success) => {
  try {
    const result = await action();
    messages.push(typeof success === 'function' ? success(result) : success);
  } catch (cause) {
    errors.push((cause as Error).message);
  }
};
function view() {
  messages.length = 0;
  errors.length = 0;
  render(<ProductionSection assets={assets} busy={false} perform={perform} />);
}

it('parses downtime reason lines and explains malformed ones', () => {
  expect(
    parseDowntimeReasons(' Changeover : 20\n\nMaterial shortage: 7.5 ')
  ).toEqual([
    { reason: 'Changeover', minutes: 20 },
    { reason: 'Material shortage', minutes: 7.5 },
  ]);
  expect(parseDowntimeReasons('')).toEqual([]);
  expect(() => parseDowntimeReasons('Jam for ten minutes')).toThrow(
    'Reason: minutes'
  );
});

it('lists recent runs with OEE and deletes with the current version', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ items: [run] } as never);
  view();
  expect(await screen.findByText(/OEE 69.27%/)).toHaveTextContent(
    'performance N/A'
  );
  expect(screen.queryByRole('option', { name: 'Old press' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Delete run from/ }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/production-runs/run-one', {
      method: 'DELETE',
      body: JSON.stringify({ version: 3 }),
    })
  );
  await waitFor(() => expect(messages).toContain('Production run deleted.'));
});

it('records a run from the form and refreshes the list', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ items: [] } as never);
  view();
  expect(
    await screen.findByText('No production runs recorded yet.')
  ).toBeInTheDocument();
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill('Producing asset', 'press');
  fill('Run start (your timezone)', '2026-10-30T06:00');
  fill('Run end (your timezone)', '2026-10-30T14:00');
  fill('Planned production minutes', '480');
  fill('Downtime minutes', '60');
  fill('Ideal cycle time (s/unit)', '30');
  fill('Total units produced', '700');
  fill('Good units', '665');
  fill('Downtime reasons (one "Reason: minutes" per line)', 'Changeover: 45');
  fireEvent.click(
    screen.getByRole('button', { name: 'Record production run' })
  );
  await waitFor(() => expect(messages).toContain('Production run recorded.'));
  const posted = vi
    .mocked(apiRequest)
    .mock.calls.find(([, options]) => options?.method === 'POST');
  expect(JSON.parse(String(posted?.[1]?.body))).toEqual({
    assetId: 'press',
    startedAt: new Date('2026-10-30T06:00').toISOString(),
    endedAt: new Date('2026-10-30T14:00').toISOString(),
    plannedMinutes: 480,
    downtimeMinutes: 60,
    downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
    idealCycleSeconds: 30,
    totalCount: 700,
    goodCount: 665,
  });
  expect(
    vi
      .mocked(apiRequest)
      .mock.calls.filter(([path]) => path === '/production-runs?limit=10')
  ).toHaveLength(2);
  fill('Producing asset', 'press');
  fill('Run start (your timezone)', '2026-10-30T06:00');
  fill('Run end (your timezone)', '2026-10-30T14:00');
  fill('Planned production minutes', '480');
  fill('Ideal cycle time (s/unit)', '30');
  fill('Total units produced', '1');
  fill('Good units', '1');
  fill('Downtime reasons (one "Reason: minutes" per line)', 'broken line');
  fireEvent.click(
    screen.getByRole('button', { name: 'Record production run' })
  );
  await waitFor(() => expect(errors[0]).toContain('Reason: minutes'));
});

it('tolerates a failed initial load', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('offline'));
  view();
  expect(
    await screen.findByText('No production runs recorded yet.')
  ).toBeInTheDocument();
});
