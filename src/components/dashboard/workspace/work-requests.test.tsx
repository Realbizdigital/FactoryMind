import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkRequestsSection } from './work-requests';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset, WorkRequest } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const stamp = '2026-11-01T08:00:00.000Z';
const assets = [
  { id: 'conveyor', name: 'Conveyor 3' },
  { id: 'press', name: 'Press 4' },
] as Asset[];
const request = (overrides: Partial<WorkRequest> = {}): WorkRequest => ({
  id: 'wr1',
  number: 'WR-000001',
  assetId: 'conveyor',
  title: 'Belt slipping',
  description: 'Stalls under load.',
  location: 'Line 3',
  urgency: 'urgent',
  status: 'open',
  requestedBy: 'bob',
  requestedByName: 'Bob Operator',
  requestedVia: 'session',
  apiTokenId: null,
  workOrderId: null,
  decisionNote: '',
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  ...overrides,
});
const kiosk = request({
  id: 'wr2',
  number: 'WR-000002',
  assetId: null,
  title: 'Oil on the floor',
  description: '',
  location: '',
  urgency: 'low',
  requestedBy: null,
  requestedByName: 'Alice',
  requestedVia: 'api_token',
  apiTokenId: 'token',
});
const messages: string[] = [];
const errors: string[] = [];
const perform: Perform = async (run, success) => {
  try {
    const result = await run();
    messages.push(typeof success === 'function' ? success(result) : success);
  } catch (cause) {
    errors.push((cause as Error).message);
  }
};
function view(requests: WorkRequest[], canTriage = true) {
  messages.length = 0;
  errors.length = 0;
  return render(
    <WorkRequestsSection
      assets={assets}
      requests={requests}
      canTriage={canTriage}
      busy={false}
      perform={perform}
    />
  );
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (call: number) => vi.mocked(apiRequest).mock.calls[call];
const sentBody = (call: number) => JSON.parse(String(sent(call)[1]?.body));

it('reports a problem with the asset, location and urgency', async () => {
  vi.mocked(apiRequest).mockResolvedValue(
    request({ number: 'WR-000007' }) as never
  );
  view([]);
  expect(
    Array.from(
      (screen.getByLabelText('Equipment with the problem') as HTMLSelectElement)
        .options
    ).map((option) => option.text)
  ).toEqual(['Not sure or not equipment', 'Conveyor 3', 'Press 4']);
  expect(screen.getByLabelText('How urgent')).toHaveValue('normal');
  fill('Problem in a few words', 'Belt slipping');
  fill('Equipment with the problem', 'conveyor');
  fill('Where it is', 'Line 3');
  fill('How urgent', 'urgent');
  fill('What you noticed', 'Stalls under load.');
  fireEvent.click(screen.getByRole('button', { name: 'Report problem' }));
  await waitFor(() =>
    expect(messages).toEqual([
      'Reported as WR-000007. It is waiting for triage.',
    ])
  );
  expect(sent(0)[0]).toBe('/work-requests');
  expect(sent(0)[1]?.method).toBe('POST');
  expect(sentBody(0)).toEqual({
    title: 'Belt slipping',
    assetId: 'conveyor',
    description: 'Stalls under load.',
    location: 'Line 3',
    urgency: 'urgent',
  });
  expect(screen.getByLabelText('Problem in a few words')).toHaveValue('');
  expect(screen.getByText('No requests are waiting for triage.')).toBeVisible();
});

it('sends no asset when none is chosen and shows a duplicate as an error', async () => {
  vi.mocked(apiRequest).mockRejectedValue(
    new BackendRequestError(
      'WR-000001 already reports this problem and is waiting for triage.',
      409,
      'request',
      'DUPLICATE_REQUEST'
    )
  );
  view([request()]);
  fill('Problem in a few words', 'belt slipping');
  fireEvent.click(screen.getByRole('button', { name: 'Report problem' }));
  await waitFor(() =>
    expect(errors).toEqual([
      'WR-000001 already reports this problem and is waiting for triage.',
    ])
  );
  expect(sentBody(0)).toMatchObject({ assetId: null, urgency: 'normal' });
  // A refused report keeps what was typed.
  expect(screen.getByLabelText('Problem in a few words')).toHaveValue(
    'belt slipping'
  );
});

it('lists open requests and accepts one at the suggested or chosen priority', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const body = JSON.parse(String(init?.body));
    return {
      workRequest: request({ status: 'accepted', version: 2 }),
      workOrder: { id: 'wo1', priority: body.priority },
    } as never;
  });
  view([request(), kiosk]);
  expect(screen.getByText('WR-000001: Belt slipping')).toBeInTheDocument();
  expect(
    screen.getByText('Urgent urgency - Conveyor 3 - Line 3')
  ).toBeInTheDocument();
  expect(screen.getByText('Stalls under load.')).toBeInTheDocument();
  expect(screen.getByText(/^Reported by Bob Operator on/)).toBeInTheDocument();
  expect(screen.getByText('Low urgency')).toBeInTheDocument();
  expect(
    screen.getByText(/^Reported by Alice through an API token on/)
  ).toBeInTheDocument();
  expect(
    screen.getByLabelText('Work order priority for WR-000001')
  ).toHaveValue('high');
  expect(
    screen.getByLabelText('Work order priority for WR-000002')
  ).toHaveValue('low');
  fireEvent.click(screen.getByRole('button', { name: 'Accept WR-000001' }));
  await waitFor(() =>
    expect(messages).toEqual([
      'WR-000001 accepted as a high priority work order.',
    ])
  );
  expect(sent(0)[0]).toBe('/work-requests/wr1/accept');
  expect(sentBody(0)).toEqual({ priority: 'high', version: 1 });
  fill('Work order priority for WR-000002', 'critical');
  fireEvent.click(screen.getByRole('button', { name: 'Accept WR-000002' }));
  await waitFor(() =>
    expect(messages.at(-1)).toBe(
      'WR-000002 accepted as a critical priority work order.'
    )
  );
  expect(sentBody(1)).toEqual({ priority: 'critical', version: 1 });
});

it('declines only with a reason', async () => {
  vi.mocked(apiRequest).mockResolvedValue(
    request({ status: 'declined', version: 2 }) as never
  );
  view([request()]);
  const reason = screen.getByLabelText('Reason to decline WR-000001');
  expect(reason).toBeRequired();
  fireEvent.click(screen.getByRole('button', { name: 'Decline WR-000001' }));
  expect(apiRequest).not.toHaveBeenCalled();
  fill('Reason to decline WR-000001', 'Facilities handle lighting');
  fireEvent.click(screen.getByRole('button', { name: 'Decline WR-000001' }));
  await waitFor(() => expect(messages).toEqual(['WR-000001 declined.']));
  expect(sent(0)[0]).toBe('/work-requests/wr1/decline');
  expect(sentBody(0)).toEqual({
    reason: 'Facilities handle lighting',
    version: 1,
  });
});

it('lets viewers report and follow requests without triage controls', () => {
  view([request()], false);
  expect(screen.getByRole('button', { name: 'Report problem' })).toBeVisible();
  expect(screen.getByText('WR-000001: Belt slipping')).toBeInTheDocument();
  expect(screen.getByText(/Follow your reports here/)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Accept WR-000001' })
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText('Reason to decline WR-000001')
  ).not.toBeInTheDocument();
});

it('loads accepted and declined requests when the history is opened', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    items: [
      request({
        id: 'wr3',
        number: 'WR-000003',
        title: 'Radio for the break room',
        assetId: null,
        status: 'declined',
        decisionNote: 'Not maintenance',
        decidedBy: 'carol',
        decidedByName: 'Carol Planner',
        decidedAt: stamp,
      }),
      request({
        status: 'accepted',
        workOrderId: 'wo1',
        decidedByName: 'Alice',
        decidedAt: stamp,
      }),
    ],
  } as never);
  const { container } = view([]);
  container.querySelector('details')!.open = true;
  expect(
    await screen.findByText('WR-000003: Radio for the break room')
  ).toBeInTheDocument();
  expect(sent(0)[0]).toBe('/work-requests?status=decided&limit=50');
  expect(
    screen.getByText(/Declined by Carol Planner on .*: Not maintenance$/)
  ).toBeInTheDocument();
  expect(
    screen.getByText('WR-000001: Belt slipping (Conveyor 3)')
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Accepted into a work order by Alice on .*\.$/)
  ).toBeInTheDocument();
});

it('says when nothing was decided yet or the history cannot load', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [] } as never);
  const { container } = view([]);
  const details = container.querySelector('details')!;
  details.open = true;
  expect(
    await screen.findByText('No requests have been accepted or declined yet.')
  ).toBeInTheDocument();
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('Server unavailable'));
  details.open = false;
  await waitFor(() => expect(details.open).toBe(false));
  details.open = true;
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Server unavailable'
  );
});
