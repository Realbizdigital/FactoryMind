import { expect } from 'vitest';
import type { backendFixture } from './backend-fixtures';

type Fixture = Awaited<ReturnType<typeof backendFixture>>;

/** Request helpers shared by the alert test files; `current` returns the active fixture. */
export function alertHelpers(current: () => Fixture) {
  async function data(response: Response | Promise<Response>) {
    return (await (await response).json()).data;
  }
  async function asset(cookie?: string) {
    const response = await current().request('/assets', {
      method: 'POST',
      cookie,
      body: { name: 'Compressor', equipmentType: 'Compressor' },
    });
    expect(response.status).toBe(201);
    return (await response.json()).data;
  }
  async function rule(
    assetId: string,
    overrides: Record<string, unknown> = {}
  ) {
    const response = await current().request('/alert-rules', {
      method: 'POST',
      body: {
        assetId,
        name: 'Hot bearing',
        metric: 'temperature',
        operator: 'gt',
        threshold: 80,
        ...overrides,
      },
    });
    expect(response.status).toBe(201);
    return (await response.json()).data;
  }
  const at = (offset: number) =>
    new Date(current().now() + offset).toISOString();
  function ingest(
    assetId: string,
    samples: [number, Record<string, number>][],
    batchId?: string
  ) {
    return current().request('/assets/' + assetId + '/telemetry', {
      method: 'POST',
      body: {
        ...(batchId ? { batchId } : {}),
        samples: samples.map(([offset, readings]) => ({
          recordedAt: at(offset),
          readings,
        })),
      },
    });
  }
  async function alerts(query = '') {
    return data(current().request('/alerts' + query));
  }
  return { data, asset, rule, at, ingest, alerts };
}
