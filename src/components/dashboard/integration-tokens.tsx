'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import {
  assetBoundScopes,
  integrationScopes,
  type IntegrationScope,
  type TokenMetadata,
} from '@/lib/integration-contracts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
const labels: Record<IntegrationScope, string> = {
  'assets:read': 'Read assets',
  'assets:write': 'Create or edit assets',
  'telemetry:read': 'Read telemetry and summaries',
  'telemetry:write': 'Submit telemetry',
  'reports:read': 'Read and export reports',
  'reports:write': 'Create, edit or delete reports',
  'work-orders:read': 'Read work orders',
  'work-orders:write': 'Create or edit work orders',
  'planning:calculate': 'Calculate capacity plans',
  'summary:read': 'Read account totals',
  'audit:read': 'Read audit events',
  'alerts:read': 'Read alert rules and alerts',
  'alerts:write': 'Manage alert rules and alert status',
  'production:read': 'Read production runs and OEE',
  'production:write': 'Record, edit or delete production runs',
  'inventory:read': 'Read spare parts and stock movements',
  'inventory:write': 'Manage spare parts and stock',
  'requests:write': 'Report problems as work requests',
};
export function IntegrationTokens() {
  const [tokens, setTokens] = useState<TokenMetadata[]>([]);
  const [assets, setAssets] = useState<{ id: string; name: string }[]>([]);
  const [scopes, setScopes] = useState<IntegrationScope[]>(['telemetry:read']);
  const [assetId, setAssetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [secret, setSecret] = useState('');
  const [visible, setVisible] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [observedAt, setObservedAt] = useState(0);
  const load = useCallback(
    () =>
      Promise.all([
        apiRequest<{ items: TokenMetadata[] }>('/auth/tokens'),
        apiRequest<{ items: { id: string; name: string }[] }>(
          '/assets?limit=100'
        ),
      ]),
    []
  );
  const accept = useCallback(
    ([credentials, registry]: Awaited<ReturnType<typeof load>>) => {
      setTokens(credentials.items);
      setAssets(registry.items);
      setObservedAt(Date.now());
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
      .catch((cause) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : 'Credentials could not be loaded.'
          );
      });
    const timer = setInterval(() => setObservedAt(Date.now()), 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [load, accept]);
  const allowed = assetId
    ? integrationScopes.filter((scope) => assetBoundScopes.includes(scope))
    : integrationScopes;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Integration API tokens</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          Give an integration only the permissions it needs. Tokens expire, can
          be revoked immediately, and never grant access to another account.
          Asset-bound tokens can read only their selected asset, its telemetry
          and, with the alert and work-order read permissions, its health index.
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {secret && (
          <div className="space-y-3 rounded-lg border p-4">
            <p role="status">
              Token created. Copy it now; the server cannot show it again. Store
              it in your integration secret manager.
            </p>
            <Label htmlFor="created-token">New API token</Label>
            <Input
              id="created-token"
              type={visible ? 'text' : 'password'}
              readOnly
              value={secret}
              autoComplete="off"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(secret);
                    setMessage(
                      'Token copied. Clear clipboard history when finished.'
                    );
                  } catch {
                    setError(
                      'Clipboard access failed. Reveal the token to copy it manually.'
                    );
                  }
                }}
              >
                Copy token
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setVisible(!visible)}
              >
                {visible ? 'Mask token' : 'Reveal token'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setSecret('');
                  setVisible(false);
                }}
              >
                Forget displayed token
              </Button>
            </div>
          </div>
        )}
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            setBusy(true);
            setError('');
            setMessage('');
            setSecret('');
            setVisible(false);
            try {
              const result = await apiRequest<{
                token: TokenMetadata;
                secret: string;
              }>('/auth/tokens', {
                method: 'POST',
                body: JSON.stringify({
                  name: data.get('name'),
                  password: data.get('password'),
                  expiresInDays: Number(data.get('days')),
                  scopes,
                  assetId: assetId || null,
                  ...(data.get('code') ? { code: data.get('code') } : {}),
                }),
              });
              setSecret(result.secret);
              form.reset();
              await refresh();
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Token creation failed.'
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="integration-name">Integration name</Label>
            <Input
              id="integration-name"
              name="name"
              maxLength={80}
              required
              placeholder="Line 1 collector"
            />
          </div>
          <div>
            <Label htmlFor="integration-days">Expires after (days)</Label>
            <Input
              id="integration-days"
              name="days"
              type="number"
              min={1}
              max={90}
              defaultValue={7}
              required
            />
          </div>
          <div>
            <Label htmlFor="integration-asset">Restrict to asset</Label>
            <select
              id="integration-asset"
              className="w-full rounded-md border bg-background p-2 text-sm"
              value={assetId}
              onChange={(event) => {
                const value = event.target.value;
                setAssetId(value);
                if (value)
                  setScopes((current) =>
                    current.filter((scope) =>
                      [
                        'assets:read',
                        'telemetry:read',
                        'telemetry:write',
                      ].includes(scope)
                    )
                  );
              }}
            >
              <option value="">
                All owned assets permitted by selected scopes
              </option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="integration-password">
              Confirm current password
            </Label>
            <Input
              id="integration-password"
              name="password"
              type="password"
              required
              maxLength={128}
              autoComplete="current-password"
            />
          </div>
          <div>
            <Label htmlFor="integration-code">
              Authentication code (only with two-factor authentication)
            </Label>
            <Input
              id="integration-code"
              name="code"
              autoComplete="one-time-code"
              maxLength={32}
            />
          </div>
          <fieldset className="space-y-2 sm:col-span-2">
            <legend className="mb-2 text-sm font-medium">Permissions</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {allowed.map((scope) => (
                <label key={scope} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={scopes.includes(scope)}
                    onChange={(event) =>
                      setScopes((current) =>
                        event.target.checked
                          ? [...current, scope]
                          : current.filter((item) => item !== scope)
                      )
                    }
                  />
                  {labels[scope]}
                </label>
              ))}
            </div>
          </fieldset>
          <Button disabled={busy || scopes.length === 0}>
            Create API token
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          Use Authorization: Bearer with HTTPS. Browser sessions are still
          required to manage credentials. Password changes revoke every API
          token; signing out of a browser does not stop existing integrations.
          At most 20 unexpired, unrevoked tokens may be active.
        </p>
        <ul className="space-y-3">
          {tokens.map((token) => (
            <li key={token.id} className="space-y-2 rounded border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{token.name}</h3>
                <span className="text-xs">
                  {token.revokedAt
                    ? 'Revoked'
                    : Date.parse(token.expiresAt) <= observedAt
                      ? 'Expired'
                      : 'Active'}
                </span>
              </div>
              <p className="break-words font-mono text-xs">
                {token.prefix}... | {token.scopes.join(', ')}
              </p>
              <p className="text-xs text-muted-foreground">
                Expires {new Date(token.expiresAt).toLocaleString()}. Last used:{' '}
                {token.lastUsedAt
                  ? new Date(token.lastUsedAt).toLocaleString()
                  : 'Never'}
                .{' '}
                {token.assetId
                  ? `Asset: ${assets.find((asset) => asset.id === token.assetId)?.name || token.assetId}`
                  : 'Account-scoped'}
              </p>
              {!token.revokedAt && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRevoking(token.id)}
                >
                  Revoke token
                </Button>
              )}
            </li>
          ))}
        </ul>
        {!tokens.length && (
          <p className="text-sm text-muted-foreground">
            No API tokens created.
          </p>
        )}
        <Button
          type="button"
          variant="destructive"
          disabled={busy || !tokens.some((token) => !token.revokedAt)}
          onClick={() => setRevoking('all')}
        >
          Revoke all API tokens
        </Button>
        <AlertDialog
          open={revoking !== null}
          onOpenChange={(open) => {
            if (!open) setRevoking(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {revoking === 'all'
                  ? 'Stop access for all integrations?'
                  : 'Revoke this API token?'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                Future requests using the revoked credential will be denied.
                Dependent integrations must receive a new token before they can
                reconnect.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep access</AlertDialogCancel>
              <AlertDialogAction
                onClick={async () => {
                  const id = revoking;
                  setRevoking(null);
                  if (!id) return;
                  setBusy(true);
                  setError('');
                  try {
                    await apiRequest(
                      id === 'all' ? '/auth/tokens' : `/auth/tokens/${id}`,
                      { method: 'DELETE' }
                    );
                    setSecret('');
                    await refresh();
                    setMessage('Integration access revoked.');
                  } catch (cause) {
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : 'Revocation failed.'
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Confirm revocation
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
