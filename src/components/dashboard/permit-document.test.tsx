import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PermitDocument } from './permit-document';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Permit } from '@/server/operations';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const step = (by: string, at: string) => ({ by, at, recordedBy: 'Alice' });
const permit: Permit = {
  id: 'ptw-1',
  number: 'PTW-000001',
  workOrderId: 'wo',
  workOrderTitle: 'Replace die',
  assetId: 'press',
  assetName: 'Press 4',
  riskClass: null,
  procedureVersion: 3,
  status: 'issued',
  note: 'Night shift; ram on blocks',
  issuedAt: '2026-11-01T08:00:00.000Z',
  issuedByName: 'Alice',
  closedAt: null,
  closedByName: null,
  isolations: [
    {
      position: 1,
      energyType: 'electrical',
      location: 'MCC-3, bucket 12',
      method: 'Open the breaker, fit a lock and tag',
      verification: 'Press start; nothing moves',
      applied: step('Ana Ruiz', '2026-11-01T08:05:00.000Z'),
      verified: step('Ben Ode', '2026-11-01T08:06:00.000Z'),
      removed: null,
    },
    {
      position: 2,
      energyType: 'gravity',
      location: 'Ram',
      method: 'Lower onto the safety blocks',
      verification: 'Ram rests on both blocks',
      applied: null,
      verified: null,
      removed: null,
    },
  ],
  isolated: false,
  restored: false,
  version: 3,
  updatedAt: '2026-11-01T08:06:00.000Z',
};

it('lays out the permit with what was recorded and blanks for the rest', async () => {
  vi.mocked(apiRequest).mockResolvedValue(permit as never);
  render(<PermitDocument id="ptw-1" />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading the permit...');
  expect(
    await screen.findByRole('heading', { name: 'Permit to work PTW-000001' })
  ).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith('/permits/ptw-1');
  expect(
    screen.getByText('In force, isolation not complete: do not start work')
  ).toBeVisible();
  expect(screen.getByText('Press 4')).toBeVisible();
  expect(screen.getByText('Version 3, 2 isolation points')).toBeVisible();
  expect(screen.getByText('Night shift; ram on blocks')).toBeVisible();
  const points = screen.getByRole('table', {
    name: 'Isolation points, applied in order and removed in reverse',
  });
  const [, first, second] = within(points).getAllByRole('row');
  expect(first).toHaveTextContent(
    /^1\. ElectricalMCC-3, bucket 12Open the breaker.*Press start; nothing movesAna Ruiz, .*recorded by AliceBen Ode, .*recorded by AliceNot recorded$/
  );
  expect(within(second).getAllByText('Not recorded')).toHaveLength(3);
  expect(
    within(screen.getByRole('table', { name: 'Signatures' }))
      .getAllByRole('rowheader')
      .map((cell) => cell.textContent)
  ).toEqual([
    'Issued by (permit issuer)',
    'Accepted by (person in charge of the work)',
    'Work complete, equipment handed back',
    'Permit closed by',
  ]);
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  fireEvent.click(screen.getByRole('button', { name: 'Print permit' }));
  expect(print).toHaveBeenCalledOnce();
});

it('says how the permit ended', async () => {
  const ended = {
    closedAt: '2026-11-01T12:00:00.000Z',
    closedByName: 'Bob',
  };
  for (const [changes, text] of [
    [{ isolated: true }, 'In force, every point isolated'],
    [
      { status: 'closed', restored: true, ...ended },
      /^Closed by Bob at [^,]+, [^,]+$/,
    ],
    [
      { status: 'cancelled', ...ended },
      /^Cancelled by Bob at .*, with isolations not recorded as removed$/,
    ],
  ] as const) {
    vi.mocked(apiRequest).mockResolvedValueOnce({
      ...permit,
      note: '',
      isolations: [permit.isolations[0]],
      ...changes,
    } as never);
    render(<PermitDocument id="ptw-1" />);
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByText('Version 3, 1 isolation point')).toBeVisible();
    expect(screen.queryByText('Note')).toBeNull();
    cleanup();
  }
});

it('asks a signed-out reader to sign in and reports other failures', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Sign in to access this resource.', 401)
  );
  render(<PermitDocument id="ptw-1" />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Sign in to access this resource.'
  );
  expect(
    screen.getByRole('link', { name: 'Sign in to open the permit' })
  ).toHaveAttribute('href', '/dashboard/account');
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError('Resource not found.', 404)
  );
  render(<PermitDocument id="ptw-1" />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Resource not found.'
  );
  expect(screen.queryByRole('link')).toBeNull();
  cleanup();
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  render(<PermitDocument id="../work-orders" />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The permit could not be loaded.'
  );
  expect(apiRequest).toHaveBeenLastCalledWith('/permits/..%2Fwork-orders');
});
