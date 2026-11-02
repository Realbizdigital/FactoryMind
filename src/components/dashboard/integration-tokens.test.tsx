import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IntegrationTokens } from './integration-tokens';
import { apiRequest } from '@/lib/api-client';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it('narrows asset permissions and keeps the one-time secret out of browser storage', async () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.startsWith('/assets'))
      return { items: [{ id: 'asset-one', name: 'Motor one' }] } as never;
    if (options?.method === 'POST')
      return { token: {}, secret: 'test-only-secret' } as never;
    return { items: [] } as never;
  });
  render(<IntegrationTokens />);
  await screen.findByRole('option', { name: 'Motor one' });
  fireEvent.click(screen.getByLabelText('Read audit events'));
  fireEvent.change(screen.getByLabelText('Restrict to asset'), {
    target: { value: 'asset-one' },
  });
  expect(screen.queryByLabelText('Read audit events')).not.toBeInTheDocument();
  // The alert and work-order reads stay on offer for the asset's health index.
  expect(
    screen.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)
  ).toEqual([
    'Read assets',
    'Read telemetry and summaries',
    'Submit telemetry',
    'Read work orders',
    'Read alert rules and alerts',
  ]);
  fireEvent.change(screen.getByLabelText('Integration name'), {
    target: { value: 'Collector' },
  });
  fireEvent.change(screen.getByLabelText('Confirm current password'), {
    target: { value: 'Test-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create API token' }));
  const input = await screen.findByLabelText('New API token');
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toHaveValue('test-only-secret');
  const call = vi
    .mocked(apiRequest)
    .mock.calls.find(([, options]) => options?.method === 'POST')!;
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({
    assetId: 'asset-one',
    scopes: ['telemetry:read'],
  });
  expect(storage).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Forget displayed token' })
  );
  expect(screen.queryByLabelText('New API token')).not.toBeInTheDocument();
  storage.mockRestore();
});
it('requires a revocation confirmation before changing integration access', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    items: [
      {
        id: 'token-one',
        name: 'Collector',
        prefix: 'fmk_example',
        scopes: ['telemetry:read'],
        createdAt: '2026-01-01',
        expiresAt: '2099-01-01',
        assetId: null,
        lastUsedAt: null,
        revokedAt: null,
      },
    ],
  } as never);
  render(<IntegrationTokens />);
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke token' }));
  expect(
    vi.mocked(apiRequest).mock.calls.some(([, o]) => o?.method === 'DELETE')
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revocation' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/auth/tokens/token-one', {
      method: 'DELETE',
    })
  );
});
