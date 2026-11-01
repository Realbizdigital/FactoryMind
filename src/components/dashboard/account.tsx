'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { IntegrationTokens } from './integration-tokens';
import { Webhooks } from './webhooks';
import { SecuritySettings } from './security-settings';
import { SecurityPosture } from './security-posture';
import {
  TeamManagement,
  WorkspaceSwitcher,
  type ActiveWorkspace,
} from './team';
import {
  apiRequest,
  ACCOUNT_EVENT,
  BackendRequestError,
  type AccountUser,
} from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
export function AccountLink() {
  const [name, setName] = useState('Account / sign in');
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      apiRequest<{ user: AccountUser | null }>('/auth/me')
        .then((result) => {
          if (alive)
            setName(
              result.user
                ? result.user.name + ' / account'
                : 'Account / sign in'
            );
        })
        .catch(() => {
          if (alive) setName('Account / sign in');
        });
    };
    refresh();
    window.addEventListener(ACCOUNT_EVENT, refresh);
    return () => {
      alive = false;
      window.removeEventListener(ACCOUNT_EVENT, refresh);
    };
  }, []);
  return (
    <Link className="underline" href="/dashboard/account">
      {name}
    </Link>
  );
}
export function AccountPanel() {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [workspace, setWorkspace] = useState<ActiveWorkspace | null>(null);
  const load = useCallback(
    () =>
      apiRequest<{
        user: AccountUser | null;
        workspace?: ActiveWorkspace | null;
        registrationEnabled: boolean;
      }>('/auth/me'),
    []
  );
  const accept = useCallback(
    (result: {
      user: AccountUser | null;
      workspace?: ActiveWorkspace | null;
      registrationEnabled: boolean;
    }) => {
      setUser(result.user);
      setWorkspace(result.workspace ?? null);
      setEnabled(result.registrationEnabled);
      setLoaded(true);
    },
    []
  );
  const refresh = useCallback(() => load().then(accept), [load, accept]);
  useEffect(() => {
    let active = true;
    load()
      .then((result) => {
        if (active) accept(result);
      })
      .catch(() => {
        if (active) {
          setLoaded(true);
          setError('The account service is unavailable.');
        }
      });
    // Switching workspaces elsewhere on the page changes what this panel shows.
    const changed = () => {
      Promise.resolve()
        .then(load)
        .then((result) => {
          if (active) accept(result);
        })
        .catch(() => {});
    };
    window.addEventListener(ACCOUNT_EVENT, changed);
    return () => {
      active = false;
      window.removeEventListener(ACCOUNT_EVENT, changed);
    };
  }, [load, accept]);
  const notify = () => window.dispatchEvent(new Event(ACCOUNT_EVENT));
  return (
    <section className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-3xl font-bold">FactoryMind account</h1>
      <p className="text-muted-foreground">
        Sign in for private server-stored reports, assets, telemetry, and
        maintenance work orders. Offline planning and browser-local reports
        remain available without an account.
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {!loaded ? (
        <p>Loading account...</p>
      ) : user ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Signed in as {user.name}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p>{user.email}</p>
              <div className="flex flex-wrap gap-4">
                <Link className="underline" href="/dashboard/workspace">
                  Open server workspace
                </Link>
                {(!workspace || workspace.role === 'owner') && (
                  <a
                    className="underline"
                    href="/api/v1/account/export"
                    download="factorymind-account-export.json"
                  >
                    Download all my account data (JSON)
                  </a>
                )}
              </div>
              <div className="flex flex-wrap gap-3">
                {[false, true].map((all) => (
                  <Button
                    key={String(all)}
                    disabled={busy}
                    variant="outline"
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        await apiRequest(
                          all ? '/auth/logout-all' : '/auth/logout',
                          { method: 'POST' }
                        );
                        setUser(null);
                        setMessage(
                          all ? 'All sessions signed out.' : 'Signed out.'
                        );
                        notify();
                      } catch (cause) {
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : 'Sign out failed.'
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {all ? 'Sign out all sessions' : 'Sign out'}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>
          <WorkspaceSwitcher active={workspace} />
          {(!workspace ||
            workspace.role === 'owner' ||
            workspace.role === 'admin') && (
            <SecurityPosture key={workspace?.ownerId ?? user.id} />
          )}
          {workspace &&
            (workspace.role === 'owner' || workspace.role === 'admin') && (
              <TeamManagement key={workspace.ownerId} active={workspace} />
            )}
          <SecuritySettings />
          <IntegrationTokens />
          {(!workspace || workspace.role === 'owner') && <Webhooks />}
          <Card>
            <CardHeader>
              <CardTitle>Change password</CardTitle>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-4"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  setBusy(true);
                  setError('');
                  try {
                    await apiRequest('/auth/password', {
                      method: 'POST',
                      body: JSON.stringify({
                        currentPassword: data.get('currentPassword'),
                        newPassword: data.get('newPassword'),
                        ...(data.get('code')
                          ? { code: String(data.get('code')) }
                          : {}),
                      }),
                    });
                    form.reset();
                    setUser(null);
                    setMessage(
                      'Password updated. Sign in again; all previous sessions and API tokens were revoked.'
                    );
                    notify();
                  } catch (cause) {
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : 'Password change failed.'
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <div>
                  <Label htmlFor="current-password">Current password</Label>
                  <Input
                    id="current-password"
                    name="currentPassword"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={128}
                  />
                </div>
                <div>
                  <Label htmlFor="replacement-password">
                    New password (12-128 characters)
                  </Label>
                  <Input
                    id="replacement-password"
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={12}
                    maxLength={128}
                  />
                </div>
                <div>
                  <Label htmlFor="password-change-code">
                    Authentication code (only with two-factor authentication)
                  </Label>
                  <Input
                    id="password-change-code"
                    name="code"
                    autoComplete="one-time-code"
                    maxLength={32}
                  />
                </div>
                <Button disabled={busy}>Update password and sign out</Button>
              </form>
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              {register ? 'Create an invited account' : 'Sign in'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              className="space-y-4"
              onSubmit={async (event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const data = new FormData(form);
                setBusy(true);
                setError('');
                setMessage('');
                const credentials = {
                  email: data.get('email'),
                  password: data.get('password'),
                  ...(needsCode && data.get('code')
                    ? { code: String(data.get('code')) }
                    : {}),
                };
                try {
                  if (register)
                    await apiRequest('/auth/register', {
                      method: 'POST',
                      body: JSON.stringify({
                        ...credentials,
                        name: data.get('name'),
                        registrationToken: data.get('registrationToken'),
                      }),
                    });
                  await apiRequest('/auth/login', {
                    method: 'POST',
                    body: JSON.stringify(credentials),
                  });
                  form.reset();
                  setNeedsCode(false);
                  await refresh();
                  notify();
                } catch (cause) {
                  if (
                    cause instanceof BackendRequestError &&
                    cause.code === 'MFA_REQUIRED'
                  ) {
                    // Keep the email and password; ask only for the code.
                    setNeedsCode(true);
                    setMessage(
                      'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'
                    );
                    return;
                  }
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : 'Authentication failed.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {register && (
                <>
                  <div>
                    <Label htmlFor="account-name">Display name</Label>
                    <Input
                      id="account-name"
                      name="name"
                      autoComplete="name"
                      required
                      maxLength={100}
                    />
                  </div>
                  <div>
                    <Label htmlFor="invitation">Registration invitation</Label>
                    <Input
                      id="invitation"
                      name="registrationToken"
                      type="password"
                      autoComplete="off"
                      required
                      maxLength={256}
                    />
                  </div>
                </>
              )}
              <div>
                <Label htmlFor="account-email">Email</Label>
                <Input
                  id="account-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                  maxLength={254}
                />
              </div>
              <div>
                <Label htmlFor="account-password">
                  Password{register ? ' (12-128 characters)' : ''}
                </Label>
                <Input
                  id="account-password"
                  name="password"
                  type="password"
                  autoComplete={register ? 'new-password' : 'current-password'}
                  required
                  minLength={register ? 12 : 1}
                  maxLength={128}
                />
              </div>
              {needsCode && !register && (
                <div>
                  <Label htmlFor="account-code">Authentication code</Label>
                  <Input
                    id="account-code"
                    name="code"
                    autoComplete="one-time-code"
                    inputMode="text"
                    required
                    maxLength={32}
                    autoFocus
                  />
                </div>
              )}
              <Button disabled={busy}>
                {busy
                  ? 'Working...'
                  : register
                    ? 'Create account and sign in'
                    : 'Sign in'}
              </Button>
            </form>
            {enabled && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setRegister(!register);
                  setError('');
                }}
              >
                {register
                  ? 'Use an existing account'
                  : 'I have a registration invitation'}
              </Button>
            )}
            {!enabled && (
              <p className="text-sm text-muted-foreground">
                New registration is disabled. Ask the server operator for
                access.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              There is no email verification or password-reset service. Store
              your credentials securely; contact the server operator if access
              is lost.
            </p>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
