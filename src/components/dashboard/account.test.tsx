import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountPanel, AccountLink } from './account';
import { apiRequest, ACCOUNT_EVENT } from '@/lib/api-client';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
vi.mock('./integration-tokens', () => ({
  IntegrationTokens: () => <p>Integration settings</p>,
}));
vi.mock('./webhooks', () => ({ Webhooks: () => <p>Webhook settings</p> }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const user = {
  id: 'one',
  name: 'Alice',
  email: 'alice@example.test',
  createdAt: '2026-01-01',
};
it('keeps offline use available when registration is disabled', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    user: null,
    registrationEnabled: false,
  });
  render(<AccountPanel />);
  expect(
    await screen.findByText(/New registration is disabled/)
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'I have a registration invitation' })
  ).not.toBeInTheDocument();
});
it('shows authentication errors without discarding the form', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ user: null, registrationEnabled: true })
    .mockRejectedValue(new Error('Email or password is incorrect.'));
  render(<AccountPanel />);
  await screen.findByRole('button', {
    name: 'I have a registration invitation',
  });
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: user.email },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'wrong-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Email or password is incorrect.'
  );
  expect(screen.getByLabelText('Email')).toHaveValue(user.email);
});
it('signs out and removes the integration controls', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ user, registrationEnabled: true });
  render(<AccountPanel />);
  expect(
    await screen.findByRole('link', {
      name: 'Download all my account data (JSON)',
    })
  ).toHaveAttribute('href', '/api/v1/account/export');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Sign out all sessions' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/auth/logout-all', {
      method: 'POST',
    })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    'All sessions signed out.'
  );
  expect(screen.queryByText('Integration settings')).not.toBeInTheDocument();
});
it('updates the account shortcut after an account event', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ user: null })
    .mockResolvedValue({ user });
  render(<AccountLink />);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledOnce());
  window.dispatchEvent(new Event(ACCOUNT_EVENT));
  expect(
    await screen.findByRole('link', { name: 'Alice / account' })
  ).toBeInTheDocument();
});
it('reports an unavailable account service', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('Internal detail'));
  render(<AccountPanel />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The account service is unavailable.'
  );
});
