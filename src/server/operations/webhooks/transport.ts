import type { DatabaseSync } from 'node:sqlite';
import type { ServiceLog } from '../../logger';
import { openSecret, webhookContext } from '../../secret-box';
import {
  createWebhookTransport,
  signPayload,
  type WebhookTransport,
} from '../../webhook-transport';

type DispatchState = {
  running: boolean;
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type DispatchConfig = {
  transport: WebhookTransport;
  /** Deliver automatically after events are queued and when retries fall due. */
  automatic: boolean;
  log?: ServiceLog;
};
export const runtime = ((
  globalThis as typeof globalThis & {
    __factoryMindWebhooks?: {
      config: DispatchConfig;
      states: WeakMap<DatabaseSync, DispatchState>;
    };
  }
).__factoryMindWebhooks ??= {
  // The logger is looked up when used: reading it here would run during module
  // initialisation, before a circular import chain has finished defining it.
  config: { transport: createWebhookTransport(), automatic: true },
  states: new WeakMap(),
});
export function configureWebhookDispatch(changes: Partial<DispatchConfig>) {
  const previous = { ...runtime.config };
  Object.assign(runtime.config, changes);
  return () => Object.assign(runtime.config, previous);
}

export function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** Sign a claimed delivery with its webhook's secret and send it; failures become messages. */
export async function sendDelivery(
  row: Record<string, unknown>,
  id: string,
  now: number
) {
  const body = String(row.payload_json);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const secret = openSecret(
      String(row.secret),
      webhookContext(String(row.webhook_id))
    );
    const response = await runtime.config.transport({
      url: String(row.url),
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'FactoryMind-Webhooks/1',
        'X-FactoryMind-Event': String(row.event),
        'X-FactoryMind-Delivery': id,
        'X-FactoryMind-Signature': signPayload(secret, body, now),
      },
    });
    status = response.status;
    if (status < 200 || status >= 300)
      error = `The endpoint answered HTTP ${status}.`;
  } catch (cause) {
    error = errorMessage(cause);
  }
  return { status, error };
}
