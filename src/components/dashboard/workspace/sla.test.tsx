import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SlaBadges, SlaComplianceSection, SlaTargetsSection } from './sla';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type {
  Asset,
  SlaReport,
  SlaTarget,
  WorkOrder,
} from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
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

const target = (
  priority: SlaTarget['priority'],
  responseHours: number | null,
  resolutionHours: number | null,
  version: number
): SlaTarget => ({
  priority,
  responseHours,
  resolutionHours,
  version,
  updatedAt: version ? '2026-10-20T00:00:00.000Z' : null,
});
const targets = [
  target('critical', 0.5, 4, 2),
  target('high', 2, 24, 1),
  target('medium', null, 72, 3),
  target('low', null, null, 0),
];
const showTargets = (canManage: boolean) =>
  render(
    <SlaTargetsSection
      targets={targets}
      canManage={canManage}
      busy={false}
      perform={perform}
    />
  );

it('shows every priority’s targets in words to roles that cannot change them', () => {
  showTargets(false);
  expect(
    screen.getByText('Critical: start within 0.5 h, complete within 4 h.')
  ).toBeVisible();
  expect(screen.getByText('Medium: complete within 72 h.')).toBeVisible();
  expect(screen.getByText('Low: no targets.')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('spinbutton')).toBeNull();
});

it('lets planners set and clear targets with the version they read', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  showTargets(true);
  expect(screen.getByLabelText('Critical response target (hours)')).toHaveValue(
    0.5
  );
  expect(screen.getByLabelText('Low resolution target (hours)')).toHaveValue(
    null
  );
  fireEvent.change(screen.getByLabelText('High response target (hours)'), {
    target: { value: '1.5' },
  });
  fireEvent.change(screen.getByLabelText('High resolution target (hours)'), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save high targets' }));
  fireEvent.change(screen.getByLabelText('Low resolution target (hours)'), {
    target: { value: '168' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save low targets' }));
  await waitFor(() =>
    expect(messages).toEqual(['High targets saved.', 'Low targets saved.'])
  );
  expect(apiRequest).toHaveBeenCalledWith('/sla/targets/high', {
    method: 'PATCH',
    body: JSON.stringify({
      responseHours: 1.5,
      resolutionHours: null,
      version: 1,
    }),
  });
  expect(apiRequest).toHaveBeenCalledWith('/sla/targets/low', {
    method: 'PATCH',
    body: JSON.stringify({
      responseHours: null,
      resolutionHours: 168,
      version: 0,
    }),
  });
});

const clock = (state: string, extra = {}) => ({
  targetHours: 2,
  dueAt: '2026-10-28T10:00:00.000Z',
  stoppedAt: null,
  state,
  breachedAt: null,
  ...extra,
});
it('labels each clock of an order with its state and due time', () => {
  const { container } = render(
    <SlaBadges
      sla={
        {
          response: clock('met', { stoppedAt: '2026-10-28T09:00:00.000Z' }),
          resolution: clock('at_risk'),
        } as WorkOrder['sla']
      }
    />
  );
  expect(container).toHaveTextContent(
    `Response metResolution at risk - due ${new Date('2026-10-28T10:00:00.000Z').toLocaleString()}`
  );
  cleanup();
  render(
    <SlaBadges
      sla={
        {
          response: clock('breached', {
            breachedAt: '2026-10-28T10:00:00.000Z',
          }),
          resolution: clock('on_track'),
        } as WorkOrder['sla']
      }
    />
  );
  expect(screen.getByText(/Response breached/)).toHaveClass('text-destructive');
  expect(screen.getByText(/Resolution on track/)).toBeVisible();
});

it('shows nothing for orders without clocks or with cancelled ones', () => {
  for (const sla of [
    undefined,
    { response: null, resolution: null },
    { response: clock('cancelled'), resolution: null },
  ]) {
    const { container } = render(<SlaBadges sla={sla as WorkOrder['sla']} />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
  }
});

const stats = (
  met: number,
  breached: number,
  running: number,
  median: number | null = null,
  p90: number | null = null
) => ({
  met,
  breached,
  running,
  compliancePercent: met + breached ? (met / (met + breached)) * 100 : null,
  medianHours: median,
  p90Hours: p90,
});
const group = {
  orders: 5,
  response: stats(2, 2, 1, 1.5, 3.4),
  resolution: stats(1, 3, 1, 5, 25),
};
const none = {
  orders: 0,
  response: stats(0, 0, 0),
  resolution: stats(0, 0, 0),
};
const report: SlaReport = {
  since: '2026-08-01T00:00:00.000Z',
  until: '2026-10-30T00:00:00.000Z',
  assetId: null,
  overall: group,
  byPriority: [
    { priority: 'critical', ...group },
    { priority: 'high', ...none },
    { priority: 'medium', ...none },
    { priority: 'low', ...none },
  ],
  byMonth: [
    { month: '2026-09', ...none },
    { month: '2026-10', ...group },
  ],
  byAsset: [
    { assetId: 'pump', name: 'Pump', ...group },
    { assetId: null, name: 'No specific asset', ...none },
  ],
};
const assets = [{ id: 'pump', name: 'Pump' }] as Asset[];

it('requests the chosen window and scope and shows compliance three ways', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report as never);
  render(<SlaComplianceSection assets={assets} />);
  fireEvent.change(screen.getByLabelText('Compliance window'), {
    target: { value: '30' },
  });
  fireEvent.change(screen.getByLabelText('Compliance scope'), {
    target: { value: 'pump' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Calculate compliance' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Response: 50% (2 of 4) met, 1 running. Resolution: 25% (1 of 4) met, 1 running.'
  );
  const url = new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[0][0])
  );
  expect(url.pathname).toBe('/reports/sla');
  expect(url.searchParams.get('assetId')).toBe('pump');
  expect(
    Date.parse(url.searchParams.get('until')!) -
      Date.parse(url.searchParams.get('since')!)
  ).toBe(30 * 86400000);
  const priorities = screen.getByRole('table', {
    name: 'Compliance by priority',
  });
  expect(
    within(priorities).getByRole('row', { name: /^Critical/ })
  ).toHaveTextContent(
    'Critical550% (2 of 4)1.5 h / 3.4 h25% (1 of 4)5 h / 25 h'
  );
  expect(
    within(priorities).getByRole('row', { name: /^High/ })
  ).toHaveTextContent('High0----');
  expect(
    screen.getByRole('table', { name: 'Compliance by month opened' })
  ).toHaveTextContent('2026-09');
  expect(
    screen.getByRole('table', {
      name: 'Compliance by asset, most breaches first',
    })
  ).toHaveTextContent('No specific asset');
});

it('explains empty windows and errors, and drops answers to superseded requests', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({
    ...report,
    overall: none,
  } as never);
  render(<SlaComplianceSection assets={assets} />);
  fireEvent.click(screen.getByRole('button', { name: 'Calculate compliance' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    'No work orders with targets were opened in this window.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Choose a range.', 400)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate compliance' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose a range.');
  let answer: (value: SlaReport) => void = () => {};
  vi.mocked(apiRequest).mockReturnValueOnce(
    new Promise((resolve) => (answer = resolve as typeof answer)) as never
  );
  fireEvent.click(screen.getByRole('button', { name: 'Calculate compliance' }));
  fireEvent.change(screen.getByLabelText('Compliance window'), {
    target: { value: '365' },
  });
  await act(async () => answer(report));
  expect(screen.queryByRole('status')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Calculate compliance' })
  ).toBeEnabled();
});
