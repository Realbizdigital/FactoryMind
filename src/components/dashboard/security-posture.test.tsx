import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SecurityPosture } from './security-posture';
import { apiRequest } from '@/lib/api-client';
import type { PostureReport } from '@/server/security-posture';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const report: PostureReport = {
  score: 67,
  grade: 'C',
  checkedAt: '2026-11-01T09:00:00.000Z',
  findings: [
    {
      id: 'owner-mfa-off',
      severity: 'high',
      title: 'The workspace owner has no two-factor authentication',
      detail: 'A stolen password alone opens the account.',
      count: 1,
      remediation:
        'The owner turns on two-factor authentication under Sign-in security on the account page.',
    },
    {
      id: 'tokens-broad',
      severity: 'medium',
      title: 'API tokens with write or broad access',
      detail: '2 active API tokens hold a write scope: ERP sync, Dashboard.',
      count: 2,
      remediation: 'The owner creates narrower replacements.',
    },
    {
      id: 'tokens-unused',
      severity: 'low',
      title: 'API tokens unused for 30 days',
      detail: '1 active API token has not been used for 30 days or more.',
      count: 1,
      remediation: 'The owner revokes it.',
    },
  ],
  passed: [
    'members-mfa-off',
    'team-mfa-optional',
    'tokens-expiring',
    'webhooks-disabled',
    'webhook-secrets-stale',
    'webhook-secrets-unreadable',
    'secrets-unencrypted',
    'invitations-stale',
    'invitations-admin',
    'owner-sessions-many',
    'audit-unchained',
  ],
};

it('ranks the findings with their severity and fix', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report);
  render(<SecurityPosture />);
  expect(await screen.findByText('Grade C')).toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledWith('/account/security-posture');
  expect(screen.getByText('Score 67 of 100')).toBeInTheDocument();
  expect(screen.getByText(/^11 of 14 checks passed/)).toBeInTheDocument();
  const list = screen.getByRole('list', { name: 'Security findings' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  expect(
    within(list)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent)
  ).toEqual([
    'High: The workspace owner has no two-factor authentication',
    'Medium: API tokens with write or broad access',
    'Low: API tokens unused for 30 days',
  ]);
  expect(
    within(list).getByText(
      '2 active API tokens hold a write scope: ERP sync, Dashboard.'
    )
  ).toBeInTheDocument();
  expect(within(list).getAllByText('Fix:')).toHaveLength(3);
  expect(
    within(list).getByText(/turns on two-factor authentication/)
  ).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
});

it('checks again on request and keeps the last report when that fails', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({
      ...report,
      score: 100,
      grade: 'A',
      findings: [],
      passed: [...report.passed, 'owner-mfa-off', 'tokens-broad'],
    })
    .mockRejectedValueOnce(
      new Error('Your role in this workspace does not allow this action.')
    );
  render(<SecurityPosture />);
  await screen.findByText('Grade C');
  const refresh = screen.getByRole('button', {
    name: 'Refresh security posture',
  });
  fireEvent.click(refresh);
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Security posture checked again.'
  );
  expect(screen.getByText('Grade A')).toBeInTheDocument();
  expect(
    screen.getByText('Every check passed. Nothing needs fixing.')
  ).toBeInTheDocument();
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(refresh);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Your role in this workspace does not allow this action.'
  );
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('Grade A')).toBeInTheDocument();
  expect(refresh).toBeEnabled();
});

it('explains a report that could not load', async () => {
  vi.mocked(apiRequest).mockRejectedValue('offline');
  render(<SecurityPosture />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The security posture could not be checked.'
  );
  expect(screen.queryByText('Checking security posture...')).toBeNull();
});
