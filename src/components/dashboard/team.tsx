'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, ACCOUNT_EVENT } from '@/lib/api-client';
import type { ActingRole, WorkspaceRole } from '@/server/teams';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Membership = {
  workspaceId: string;
  ownerName: string;
  ownerEmail: string;
  role: ActingRole;
  joinedAt: string;
};
type Team = {
  owner: { id: string; name: string; email: string };
  requireMfa: boolean;
  members: {
    userId: string;
    name: string;
    email: string;
    role: WorkspaceRole;
    joinedAt: string;
    mfaEnabled: boolean;
  }[];
  invitations: {
    id: string;
    role: WorkspaceRole;
    createdAt: string;
    expiresAt: string;
    createdBy: string;
  }[];
};
export type ActiveWorkspace = {
  ownerId: string;
  ownerName: string;
  role: ActingRole;
};

const roleLabels: Record<WorkspaceRole, string> = {
  admin: 'Admin: everything except admins, export and webhooks',
  planner: 'Planner: assets, alert rules, reports, audit log',
  technician: 'Technician: work orders, telemetry, parts, production',
  viewer: 'Viewer: read only',
};
const roles = Object.keys(roleLabels) as WorkspaceRole[];

function useRunner(reload: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const run = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      await reload();
      setMessage(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, message, setError, run };
}
function Feedback({ error, message }: { error: string; message: string }) {
  return (
    <>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}

/** Choose which workspace this browser acts in, and join one with an invitation. */
export function WorkspaceSwitcher({
  active,
}: {
  active: ActiveWorkspace | null;
}) {
  const [items, setItems] = useState<Membership[]>([]);
  const load = useCallback(
    () =>
      apiRequest<{ items: Membership[] }>('/account/memberships').then(
        (result) => setItems(result.items)
      ),
    []
  );
  const { busy, error, message, setError, run } = useRunner(load);
  useEffect(() => {
    load().catch((cause) =>
      setError(
        cause instanceof Error ? cause.message : 'Workspaces could not load.'
      )
    );
  }, [load, setError]);
  const changed = () => window.dispatchEvent(new Event(ACCOUNT_EVENT));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Workspaces</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Feedback error={error} message={message} />
        {active && (
          <p className="text-sm">
            This browser is working in{' '}
            <strong>
              {active.role === 'owner'
                ? 'your own workspace'
                : `${active.ownerName}'s workspace`}
            </strong>{' '}
            as {active.role}.
          </p>
        )}
        <ul className="space-y-2">
          {items.map((item) => {
            const current = active?.ownerId === item.workspaceId;
            return (
              <li
                key={item.workspaceId}
                className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"
              >
                <span className="min-w-0 flex-1 break-words">
                  {item.role === 'owner'
                    ? 'Your workspace'
                    : `${item.ownerName} (${item.ownerEmail})`}{' '}
                  - {item.role}
                </span>
                {current ? (
                  <span className="text-xs">Current</span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      run(
                        async () => {
                          await apiRequest('/account/memberships/active', {
                            method: 'POST',
                            body: JSON.stringify({
                              workspaceId: item.workspaceId,
                            }),
                          });
                          changed();
                        },
                        `Switched to ${item.role === 'owner' ? 'your workspace' : item.ownerName + "'s workspace"}.`
                      )
                    }
                  >
                    Switch to{' '}
                    {item.role === 'owner' ? 'my workspace' : item.ownerName}
                  </Button>
                )}
                {item.role !== 'owner' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await apiRequest(
                          `/account/memberships/${item.workspaceId}`,
                          { method: 'DELETE' }
                        );
                        changed();
                      }, `You left ${item.ownerName}'s workspace.`)
                    }
                  >
                    Leave {item.ownerName}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const code = new FormData(form).get('code');
            void run(async () => {
              await apiRequest('/account/memberships/accept', {
                method: 'POST',
                body: JSON.stringify({ code }),
              });
              form.reset();
            }, 'Invitation accepted. Switch to the workspace to start.');
          }}
        >
          <div className="min-w-0 flex-1">
            <Label htmlFor="invitation-code">Invitation code</Label>
            <Input
              id="invitation-code"
              name="code"
              required
              autoComplete="off"
              maxLength={40}
              placeholder="fmi_..."
            />
          </div>
          <Button disabled={busy}>Join workspace</Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Members, invitations and team settings for owners and admins. */
export function TeamManagement({ active }: { active: ActiveWorkspace }) {
  const [team, setTeam] = useState<Team | null>(null);
  const [code, setCode] = useState('');
  const load = useCallback(
    () => apiRequest<Team>('/account/team').then(setTeam),
    []
  );
  const { busy, error, message, setError, run } = useRunner(load);
  useEffect(() => {
    load().catch((cause) =>
      setError(cause instanceof Error ? cause.message : 'Team could not load.')
    );
  }, [load, setError]);
  const owner = active.role === 'owner';
  // Admins manage everyone below admin; only the owner manages admins.
  const manageable = (role: WorkspaceRole) => owner || role !== 'admin';
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Team for{' '}
          {owner ? 'your workspace' : `${active.ownerName}'s workspace`}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <Feedback error={error} message={message} />
        {code && (
          <div className="space-y-2 rounded-lg border p-4">
            <p>
              Share this code with the person you are inviting. It works once
              and is not shown again.
            </p>
            <Label htmlFor="new-invitation">New invitation code</Label>
            <Input id="new-invitation" readOnly value={code} />
            <Button type="button" variant="ghost" onClick={() => setCode('')}>
              Forget displayed code
            </Button>
          </div>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void run(async () => {
              const result = await apiRequest<{ code: string }>(
                '/account/team/invitations',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    role: data.get('role'),
                    expiresInDays: Number(data.get('days')),
                  }),
                }
              );
              setCode(result.code);
            }, 'Invitation created.');
          }}
        >
          <div>
            <Label htmlFor="invite-role">Role for the new member</Label>
            <select
              id="invite-role"
              name="role"
              defaultValue="technician"
              className="w-full rounded-md border bg-background p-2 text-sm"
            >
              {roles.filter(manageable).map((role) => (
                <option key={role} value={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="invite-days">Valid for (days)</Label>
            <Input
              id="invite-days"
              name="days"
              type="number"
              min={1}
              max={14}
              defaultValue={7}
              required
            />
          </div>
          <Button disabled={busy}>Create invitation</Button>
        </form>
        {team && (
          <>
            <ul aria-label="Members" className="space-y-2">
              {team.members.map((member) => (
                <li
                  key={member.userId}
                  className="flex flex-wrap items-center gap-2 rounded border p-3 text-sm"
                >
                  <span className="min-w-0 flex-1 break-words">
                    {member.name} ({member.email})
                    {member.mfaEnabled ? '' : ' - no two-factor authentication'}
                  </span>
                  {manageable(member.role) ? (
                    <>
                      <Label
                        className="sr-only"
                        htmlFor={'member-role-' + member.userId}
                      >
                        Role for {member.name}
                      </Label>
                      <select
                        id={'member-role-' + member.userId}
                        value={member.role}
                        disabled={busy}
                        className="rounded border bg-background p-2 text-sm"
                        onChange={(event) =>
                          run(
                            () =>
                              apiRequest(
                                `/account/team/members/${member.userId}`,
                                {
                                  method: 'PATCH',
                                  body: JSON.stringify({
                                    role: event.target.value,
                                  }),
                                }
                              ),
                            `${member.name} is now ${event.target.value}.`
                          )
                        }
                      >
                        {roles.filter(manageable).map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          run(
                            () =>
                              apiRequest(
                                `/account/team/members/${member.userId}`,
                                { method: 'DELETE' }
                              ),
                            `${member.name} was removed.`
                          )
                        }
                      >
                        Remove {member.name}
                      </Button>
                    </>
                  ) : (
                    <span className="text-xs">{member.role}</span>
                  )}
                </li>
              ))}
            </ul>
            {!team.members.length && <p className="text-sm">No members yet.</p>}
            {team.invitations.length > 0 && (
              <ul aria-label="Pending invitations" className="space-y-2">
                {team.invitations.map((invitation) => (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <span>
                      {invitation.role} invitation from {invitation.createdBy},
                      expires {new Date(invitation.expiresAt).toLocaleString()}
                    </span>
                    {manageable(invitation.role) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          run(
                            () =>
                              apiRequest(
                                `/account/team/invitations/${invitation.id}`,
                                { method: 'DELETE' }
                              ),
                            'Invitation revoked.'
                          )
                        }
                      >
                        Revoke {invitation.role} invitation
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {owner && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={team.requireMfa}
                  disabled={busy}
                  onChange={(event) =>
                    run(
                      () =>
                        apiRequest('/account/team', {
                          method: 'PATCH',
                          body: JSON.stringify({
                            requireMfa: event.target.checked,
                          }),
                        }),
                      event.target.checked
                        ? 'Members now need two-factor authentication.'
                        : 'Two-factor authentication is optional for members.'
                    )
                  }
                />
                Require two-factor authentication for members
              </label>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
