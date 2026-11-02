import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { TeamManagement, WorkspaceSwitcher } from './team';
import { apiRequest, ACCOUNT_EVENT } from '@/lib/api-client';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const memberships = {
  items: [
    {
      workspaceId: 'me',
      ownerName: 'Bob',
      ownerEmail: 'bob@example.test',
      role: 'owner',
      joinedAt: '2026-01-01',
    },
    {
      workspaceId: 'alice',
      ownerName: 'Alice',
      ownerEmail: 'alice@example.test',
      role: 'technician',
      joinedAt: '2026-10-01',
    },
  ],
};
const team = {
  owner: { id: 'alice', name: 'Alice', email: 'alice@example.test' },
  requireMfa: false,
  members: [
    {
      userId: 'carol',
      name: 'Carol',
      email: 'carol@example.test',
      role: 'technician',
      joinedAt: '2026-10-01',
      mfaEnabled: false,
    },
    {
      userId: 'dan',
      name: 'Dan',
      email: 'dan@example.test',
      role: 'admin',
      joinedAt: '2026-10-01',
      mfaEnabled: true,
    },
  ],
  invitations: [
    {
      id: 'invite-1',
      role: 'viewer',
      createdAt: '2026-10-28T00:00:00.000Z',
      expiresAt: '2026-11-04T00:00:00.000Z',
      createdBy: 'Alice',
    },
  ],
};

it('switches workspaces, joins with a code and leaves', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) =>
    path === '/account/memberships' ? memberships : {}
  );
  const changed = vi.fn();
  window.addEventListener(ACCOUNT_EVENT, changed);
  render(
    <WorkspaceSwitcher
      active={{ ownerId: 'me', ownerName: 'Bob', role: 'owner' }}
    />
  );
  expect(
    (await screen.findByText('your own workspace')).parentElement
  ).toHaveTextContent(
    'This browser is working in your own workspace as owner.'
  );
  // The memberships load after the first render.
  fireEvent.click(
    await screen.findByRole('button', { name: 'Switch to Alice' })
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/memberships/active', {
      method: 'POST',
      body: JSON.stringify({ workspaceId: 'alice' }),
    })
  );
  expect(await screen.findByRole('status')).toHaveTextContent(
    "Switched to Alice's workspace."
  );
  expect(changed).toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Invitation code'), {
    target: { value: 'fmi_code' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Join workspace' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/memberships/accept', {
      method: 'POST',
      body: JSON.stringify({ code: 'fmi_code' }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Leave Alice' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/memberships/alice', {
      method: 'DELETE',
    })
  );
  window.removeEventListener(ACCOUNT_EVENT, changed);
});

it('lets the owner invite, change roles, remove members and require MFA', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path === '/account/team') return team;
    if (path === '/account/team/invitations') return { code: 'fmi_secret' };
    return {};
  });
  render(
    <TeamManagement
      active={{ ownerId: 'alice', ownerName: 'Alice', role: 'owner' }}
    />
  );
  expect(
    await screen.findByText(/Carol \(carol@example.test\) - no two-factor/)
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Role for the new member'), {
    target: { value: 'planner' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
  expect(await screen.findByLabelText('New invitation code')).toHaveValue(
    'fmi_secret'
  );
  expect(apiRequest).toHaveBeenCalledWith('/account/team/invitations', {
    method: 'POST',
    body: JSON.stringify({ role: 'planner', expiresInDays: 7 }),
  });
  fireEvent.change(screen.getByLabelText('Role for Dan'), {
    target: { value: 'viewer' },
  });
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/team/members/dan', {
      method: 'PATCH',
      body: JSON.stringify({ role: 'viewer' }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove Carol' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Revoke viewer invitation' })
  );
  fireEvent.click(
    screen.getByLabelText('Require two-factor authentication for members')
  );
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/account/team', {
      method: 'PATCH',
      body: JSON.stringify({ requireMfa: true }),
    })
  );
});

it('limits admins to members below admin', async () => {
  vi.mocked(apiRequest).mockResolvedValue(team);
  render(
    <TeamManagement
      active={{ ownerId: 'alice', ownerName: 'Alice', role: 'admin' }}
    />
  );
  expect(
    await screen.findByText("Team for Alice's workspace")
  ).toBeInTheDocument();
  await screen.findByText(/Dan/);
  expect(screen.queryByLabelText('Role for Dan')).toBeNull();
  expect(screen.getByLabelText('Role for Carol')).toBeInTheDocument();
  expect(
    Array.from(
      (screen.getByLabelText('Role for the new member') as HTMLSelectElement)
        .options
    ).map((option) => option.value)
  ).toEqual(['planner', 'technician', 'viewer']);
  expect(
    screen.queryByLabelText('Require two-factor authentication for members')
  ).toBeNull();
});

it('reports load failures', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('Not allowed.'));
  render(<WorkspaceSwitcher active={null} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed.');
});
