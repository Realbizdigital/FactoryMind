'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import {
  webhookEventLabels,
  webhookEvents,
  type WebhookEvent,
} from '@/lib/webhook-events';
import type { Webhook, WebhookDelivery } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Run = (work: () => Promise<unknown>, success: string) => Promise<void>;

/** Signed HTTPS callbacks for alerts, work orders and stock, managed by the account owner. */
export function Webhooks() {
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [events, setEvents] = useState<WebhookEvent[]>(['alert.opened']);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const load = useCallback(
    () =>
      apiRequest<{ items: Webhook[] }>('/account/webhooks').then((result) =>
        setHooks(result.items)
      ),
    []
  );
  useEffect(() => {
    load().catch((cause) =>
      setError(
        cause instanceof Error ? cause.message : 'Webhooks could not be loaded.'
      )
    );
  }, [load]);
  const run: Run = async (work, success) => {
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
  return (
    <Card>
      <CardHeader>
        <CardTitle>Event webhooks</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          Send alerts, work-order and stock events to chat, paging or ticketing
          tools. FactoryMind posts JSON to public HTTPS endpoints only, signs
          every request with your webhook secret and retries failures six times
          over about nine hours.
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {secret && (
          <div className="space-y-2 rounded-lg border p-4">
            <p>
              Signing secret created. Copy it into the receiving service now; it
              is not shown again.
            </p>
            <Label htmlFor="webhook-secret">Webhook signing secret</Label>
            <Input
              id="webhook-secret"
              type="password"
              readOnly
              value={secret}
              autoComplete="off"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  navigator.clipboard.writeText(secret).then(
                    () => setMessage('Signing secret copied.'),
                    () => setError('Clipboard access failed.')
                  )
                }
              >
                Copy signing secret
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setSecret('')}
              >
                Forget displayed secret
              </Button>
            </div>
          </div>
        )}
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void run(async () => {
              const result = await apiRequest<{ secret: string }>(
                '/account/webhooks',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    name: data.get('name'),
                    url: data.get('url'),
                    events,
                    password: data.get('password'),
                    ...(data.get('code') ? { code: data.get('code') } : {}),
                  }),
                }
              );
              setSecret(result.secret);
              form.reset();
            }, 'Webhook created.');
          }}
        >
          <div>
            <Label htmlFor="webhook-name">Webhook name</Label>
            <Input
              id="webhook-name"
              name="name"
              required
              maxLength={80}
              placeholder="Maintenance channel"
            />
          </div>
          <div>
            <Label htmlFor="webhook-url">Endpoint URL</Label>
            <Input
              id="webhook-url"
              name="url"
              type="url"
              required
              maxLength={2048}
              placeholder="https://hooks.example.com/factorymind"
            />
          </div>
          <div>
            <Label htmlFor="webhook-password">
              Current password for webhooks
            </Label>
            <Input
              id="webhook-password"
              name="password"
              type="password"
              required
              maxLength={128}
              autoComplete="current-password"
            />
          </div>
          <div>
            <Label htmlFor="webhook-code">
              Webhook authentication code (only with two-factor authentication)
            </Label>
            <Input
              id="webhook-code"
              name="code"
              autoComplete="one-time-code"
              maxLength={32}
            />
          </div>
          <fieldset className="space-y-2 sm:col-span-2">
            <legend className="mb-2 text-sm font-medium">
              Send these events
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {webhookEvents.map((event) => (
                <label key={event} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={events.includes(event)}
                    onChange={(change) =>
                      setEvents((current) =>
                        change.target.checked
                          ? [...current, event]
                          : current.filter((item) => item !== event)
                      )
                    }
                  />
                  {webhookEventLabels[event]}
                </label>
              ))}
            </div>
          </fieldset>
          <Button disabled={busy || !events.length}>Create webhook</Button>
        </form>
        <ul className="space-y-3">
          {hooks.map((hook) => (
            <WebhookItem
              key={hook.id}
              hook={hook}
              busy={busy}
              run={run}
              onSecret={setSecret}
            />
          ))}
        </ul>
        {!hooks.length && <p className="text-sm">No webhooks yet.</p>}
      </CardContent>
    </Card>
  );
}

function WebhookItem({
  hook,
  busy,
  run,
  onSecret,
}: {
  hook: Webhook;
  busy: boolean;
  run: Run;
  onSecret: (secret: string) => void;
}) {
  const [deliveries, setDeliveries] = useState<WebhookDelivery[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const path = '/account/webhooks/' + hook.id;
  const loadDeliveries = () =>
    apiRequest<{ items: WebhookDelivery[] }>(path + '/deliveries?limit=20')
      .then((result) => setDeliveries(result.items))
      .catch(() => setDeliveries([]));
  const act = (work: () => Promise<unknown>, success: string) =>
    run(async () => {
      await work();
      if (deliveries) await loadDeliveries();
    }, success);
  return (
    <li className="space-y-2 rounded border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{hook.name}</h3>
        <span className="text-xs">{hook.enabled ? 'Enabled' : 'Disabled'}</span>
      </div>
      <p className="break-all font-mono text-xs">{hook.url}</p>
      <p className="text-xs text-muted-foreground">
        {hook.events.map((event) => webhookEventLabels[event]).join(', ')}.
        Secret {hook.secretPrefix}... Last delivery:{' '}
        {hook.lastDeliveryAt
          ? `${hook.lastStatus} ${new Date(hook.lastDeliveryAt).toLocaleString()}`
          : 'none yet'}
        . {hook.pending} queued.
        {hook.failureStreak > 0 &&
          ` ${hook.failureStreak} event(s) in a row could not be delivered.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !hook.enabled}
          onClick={() =>
            act(
              () =>
                apiRequest<WebhookDelivery>(path + '/test', {
                  method: 'POST',
                }).then((result) => {
                  if (result.status !== 'delivered')
                    throw new Error(
                      `Test event not delivered: ${result.error ?? result.status}`
                    );
                }),
              'Test event delivered.'
            )
          }
        >
          Send test event to {hook.name}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            act(
              () =>
                apiRequest(path, {
                  method: 'PATCH',
                  body: JSON.stringify({
                    enabled: !hook.enabled,
                    version: hook.version,
                  }),
                }),
              hook.enabled ? 'Webhook disabled.' : 'Webhook enabled.'
            )
          }
        >
          {hook.enabled ? 'Disable' : 'Enable'} {hook.name}
        </Button>
        {confirming ? (
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  apiRequest(path, {
                    method: 'DELETE',
                    body: JSON.stringify({ version: hook.version }),
                  }),
                'Webhook deleted.'
              )
            }
          >
            Confirm deleting {hook.name}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Delete {hook.name}
          </Button>
        )}
      </div>
      <details
        className="text-sm"
        onToggle={(event) => {
          if (event.currentTarget.open && !deliveries) void loadDeliveries();
        }}
      >
        <summary className="cursor-pointer">
          Recent deliveries and signing secret for {hook.name}
        </summary>
        <div className="mt-2 space-y-3">
          {deliveries && !deliveries.length && <p>No deliveries yet.</p>}
          <ul className="space-y-1">
            {deliveries?.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">
                  {new Date(item.createdAt).toLocaleString()} {item.event}:{' '}
                  {item.status}
                  {item.responseStatus ? ` (HTTP ${item.responseStatus})` : ''}
                  {item.attempts > 1 ? `, ${item.attempts} attempts` : ''}
                  {item.error && item.status !== 'delivered'
                    ? ` - ${item.error}`
                    : ''}
                </span>
                {item.status !== 'pending' && hook.enabled && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      act(
                        () =>
                          apiRequest(
                            `${path}/deliveries/${item.id}/redeliver`,
                            { method: 'POST' }
                          ),
                        'Delivery queued again.'
                      )
                    }
                  >
                    Redeliver
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const fields = new FormData(form);
              const password = fields.get('password');
              const code = fields.get('code');
              void run(async () => {
                const result = await apiRequest<{ secret: string }>(
                  path + '/rotate-secret',
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      password,
                      ...(code ? { code } : {}),
                      version: hook.version,
                    }),
                  }
                );
                onSecret(result.secret);
                form.reset();
              }, 'Signing secret replaced. Update the receiving service.');
            }}
          >
            <div>
              <Label htmlFor={'rotate-' + hook.id}>
                Password to replace the signing secret
              </Label>
              <Input
                id={'rotate-' + hook.id}
                name="password"
                type="password"
                required
                maxLength={128}
                autoComplete="current-password"
              />
            </div>
            <div>
              <Label htmlFor={'rotate-code-' + hook.id}>
                Code to replace the signing secret (with two-factor on)
              </Label>
              <Input
                id={'rotate-code-' + hook.id}
                name="code"
                autoComplete="one-time-code"
                maxLength={32}
              />
            </div>
            <Button size="sm" disabled={busy}>
              Replace signing secret
            </Button>
          </form>
        </div>
      </details>
    </li>
  );
}
