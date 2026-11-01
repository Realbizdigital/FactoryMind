import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { SecuritySettings } from './security-settings';
import { apiRequest } from '@/lib/api-client';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const off = {
  enabled: false,
  enabledAt: null,
  setupPending: false,
  recoveryCodesRemaining: 0,
};
const on = {
  enabled: true,
  enabledAt: '2026-10-28T00:00:00.000Z',
  setupPending: false,
  recoveryCodesRemaining: 9,
};
const sessions = {
  items: [
    {
      id: 'here',
      createdAt: '2026-10-28T08:00:00.000Z',
      expiresAt: '2026-10-28T16:00:00.000Z',
      lastSeenAt: '2026-10-28T09:00:00.000Z',
      userAgent: 'Firefox on Linux',
      current: true,
    },
    {
      id: 'phone',
      createdAt: '2026-10-27T08:00:00.000Z',
      expiresAt: '2026-10-27T16:00:00.000Z',
      lastSeenAt: null,
      userAgent: '',
      current: false,
    },
  ],
};
function serve(mfa: () => unknown, extra: Record<string, unknown> = {}) {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path === '/auth/mfa') return mfa();
    if (path === '/auth/sessions') return sessions;
    if (path in extra) return extra[path];
    return {};
  });
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('sets up two-factor authentication and shows recovery codes once', async () => {
  let enabled = false;
  serve(() => (enabled ? on : off), {
    '/auth/mfa/setup': {
      secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
      otpauthUrl: 'otpauth://totp/FactoryMind:alice?secret=JBSW',
    },
    '/auth/mfa/enable': { recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] },
  });
  render(<SecuritySettings />);
  expect(await screen.findByText(/Off\. Turn it on/)).toBeInTheDocument();
  fill('Password to set up two-factor authentication', 'pw');
  fireEvent.click(
    screen.getByRole('button', { name: 'Set up two-factor authentication' })
  );
  expect(await screen.findByLabelText('Setup key')).toHaveValue(
    'JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP'
  );
  expect(
    screen.getByRole('link', { name: 'Open setup link in authenticator app' })
  ).toHaveAttribute('href', 'otpauth://totp/FactoryMind:alice?secret=JBSW');
  enabled = true;
  fill('6-digit code from the app', '123456');
  fireEvent.click(
    screen.getByRole('button', { name: 'Turn on two-factor authentication' })
  );
  const list = await screen.findByRole('list', { name: 'Recovery codes' });
  expect(list).toHaveTextContent('abcde-fghjk');
  expect(apiRequest).toHaveBeenCalledWith('/auth/mfa/enable', {
    method: 'POST',
    body: JSON.stringify({ code: '123456' }),
  });
  expect(
    await screen.findByText(/9 unused recovery codes/)
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'I have saved my recovery codes' })
  );
  expect(screen.queryByRole('list', { name: 'Recovery codes' })).toBeNull();
});

it('replaces recovery codes and turns the second factor off with password and code', async () => {
  serve(() => on, {
    '/auth/mfa/recovery-codes': { recoveryCodes: ['zzzzz-yyyyy'] },
  });
  render(<SecuritySettings />);
  await screen.findByText(/On since/);
  fill('Password (replace recovery codes)', 'pw');
  fill('Authentication code (replace recovery codes)', '654321');
  fireEvent.click(
    screen.getByRole('button', { name: 'Replace recovery codes' })
  );
  expect(
    await screen.findByRole('list', { name: 'Recovery codes' })
  ).toHaveTextContent('zzzzz-yyyyy');
  fill('Password (turn off two-factor authentication)', 'pw');
  fill('Authentication code (turn off two-factor authentication)', '111111');
  fireEvent.click(
    screen.getByRole('button', { name: 'Turn off two-factor authentication' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/auth/mfa/disable', {
      method: 'POST',
      body: JSON.stringify({ password: 'pw', code: '111111' }),
    })
  );
});

it('lists sessions and signs out another browser', async () => {
  serve(() => off);
  render(<SecuritySettings />);
  expect(
    await screen.findByText(/This browser: Firefox on Linux/)
  ).toBeInTheDocument();
  expect(screen.getByText(/Other browser: Unknown device/)).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: /^Sign out session from / })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/auth/sessions/phone', {
      method: 'DELETE',
    })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Session signed out.'
  );
  expect(
    screen.getByRole('button', { name: 'Sign out this browser' })
  ).toBeInTheDocument();
});

it('reports load and request failures', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('Sign in first.'));
  render(<SecuritySettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in first.');
});
