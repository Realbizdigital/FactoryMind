'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { SessionSummary } from '@/server/mfa';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Status = {
  enabled: boolean;
  enabledAt: string | null;
  setupPending: boolean;
  recoveryCodesRemaining: number;
};

/** Two-factor authentication and the signed-in person's browser sessions. */
export function SecuritySettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [setup, setSetup] = useState<{
    secret: string;
    otpauthUrl: string;
  } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const load = useCallback(
    () =>
      Promise.all([
        apiRequest<Status>('/auth/mfa'),
        apiRequest<{ items: SessionSummary[] }>('/auth/sessions'),
      ]).then(([mfa, list]) => {
        setStatus(mfa);
        setSessions(list.items);
      }),
    []
  );
  useEffect(() => {
    load().catch((cause) =>
      setError(
        cause instanceof Error
          ? cause.message
          : 'Security settings could not be loaded.'
      )
    );
  }, [load]);
  const run = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      await load();
      setMessage(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  };
  const confirmForm = (
    path: string,
    label: string,
    success: string,
    after: (result: { recoveryCodes?: string[] }) => void
  ) => (
    <form
      className="grid gap-3 sm:grid-cols-3 sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void run(async () => {
          const result = await apiRequest<{ recoveryCodes?: string[] }>(path, {
            method: 'POST',
            body: JSON.stringify({
              password: data.get('password'),
              code: data.get('code'),
            }),
          });
          form.reset();
          after(result);
        }, success);
      }}
    >
      <div>
        <Label htmlFor={path + '-password'}>Password ({label})</Label>
        <Input
          id={path + '-password'}
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={128}
        />
      </div>
      <div>
        <Label htmlFor={path + '-code'}>Authentication code ({label})</Label>
        <Input
          id={path + '-code'}
          name="code"
          autoComplete="one-time-code"
          required
          maxLength={32}
        />
      </div>
      <Button variant="outline" disabled={busy}>
        {label[0].toUpperCase() + label.slice(1)}
      </Button>
    </form>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-in security</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        <section className="space-y-3">
          <h3 className="font-medium">Two-factor authentication</h3>
          {status && (
            <p className="text-sm">
              {status.enabled
                ? `On since ${new Date(status.enabledAt!).toLocaleDateString()}. ${status.recoveryCodesRemaining} unused recovery codes.`
                : 'Off. Turn it on so a stolen password alone cannot open this account.'}
            </p>
          )}
          {codes.length > 0 && (
            <div className="space-y-2 rounded-lg border p-4">
              <p>
                Save these recovery codes somewhere safe. Each works once if you
                lose your authenticator; they are not shown again.
              </p>
              <ul
                aria-label="Recovery codes"
                className="grid grid-cols-2 gap-1 font-mono text-sm"
              >
                {codes.map((value) => (
                  <li key={value}>{value}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    navigator.clipboard.writeText(codes.join('\n')).then(
                      () => setMessage('Recovery codes copied.'),
                      () => setError('Clipboard access failed.')
                    )
                  }
                >
                  Copy recovery codes
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setCodes([])}
                >
                  I have saved my recovery codes
                </Button>
              </div>
            </div>
          )}
          {status && !status.enabled && !setup && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const password = new FormData(form).get('password');
                void run(async () => {
                  setSetup(
                    await apiRequest('/auth/mfa/setup', {
                      method: 'POST',
                      body: JSON.stringify({ password }),
                    })
                  );
                  form.reset();
                }, 'Add the key to your authenticator app, then confirm a code.');
              }}
            >
              <div>
                <Label htmlFor="mfa-password">
                  Password to set up two-factor authentication
                </Label>
                <Input
                  id="mfa-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={128}
                />
              </div>
              <Button disabled={busy}>Set up two-factor authentication</Button>
            </form>
          )}
          {setup && (
            <div className="space-y-3 rounded-lg border p-4">
              <p className="text-sm">
                In your authenticator app, add an account with this setup key
                (time-based, 6 digits, 30 seconds), or open the setup link on a
                device with the app installed.
              </p>
              <Label htmlFor="mfa-secret">Setup key</Label>
              <Input
                id="mfa-secret"
                readOnly
                value={setup.secret.replace(/(.{4})/g, '$1 ').trim()}
                className="font-mono"
              />
              <a className="text-sm underline" href={setup.otpauthUrl}>
                Open setup link in authenticator app
              </a>
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const code = new FormData(event.currentTarget).get('code');
                  void run(async () => {
                    const result = await apiRequest<{
                      recoveryCodes: string[];
                    }>('/auth/mfa/enable', {
                      method: 'POST',
                      body: JSON.stringify({ code }),
                    });
                    setSetup(null);
                    setCodes(result.recoveryCodes);
                  }, 'Two-factor authentication is on. Other sessions were signed out.');
                }}
              >
                <div>
                  <Label htmlFor="mfa-confirm">6-digit code from the app</Label>
                  <Input
                    id="mfa-confirm"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    required
                    maxLength={6}
                  />
                </div>
                <Button disabled={busy}>
                  Turn on two-factor authentication
                </Button>
              </form>
            </div>
          )}
          {status?.enabled && (
            <div className="space-y-4">
              {confirmForm(
                '/auth/mfa/recovery-codes',
                'replace recovery codes',
                'New recovery codes created; the old ones no longer work.',
                (result) => setCodes(result.recoveryCodes ?? [])
              )}
              {confirmForm(
                '/auth/mfa/disable',
                'turn off two-factor authentication',
                'Two-factor authentication is off.',
                () => setCodes([])
              )}
            </div>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="font-medium">Signed-in browsers</h3>
          <ul className="space-y-2">
            {sessions.map((session) => (
              <li
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"
              >
                <span className="min-w-0 flex-1 break-words">
                  {session.current ? 'This browser' : 'Other browser'}:{' '}
                  {session.userAgent || 'Unknown device'}. Signed in{' '}
                  {new Date(session.createdAt).toLocaleString()}
                  {session.lastSeenAt
                    ? `, last active ${new Date(session.lastSeenAt).toLocaleString()}`
                    : ''}
                  .
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    session.current
                      ? apiRequest(`/auth/sessions/${session.id}`, {
                          method: 'DELETE',
                        }).then(
                          () => window.location.reload(),
                          (cause) =>
                            setError(
                              cause instanceof Error
                                ? cause.message
                                : 'Sign-out failed.'
                            )
                        )
                      : run(
                          () =>
                            apiRequest(`/auth/sessions/${session.id}`, {
                              method: 'DELETE',
                            }),
                          'Session signed out.'
                        )
                  }
                >
                  {session.current
                    ? 'Sign out this browser'
                    : `Sign out session from ${new Date(session.createdAt).toLocaleString()}`}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      </CardContent>
    </Card>
  );
}
