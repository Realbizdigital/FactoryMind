import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { assessCriticality, createAsset, getAsset } from './operations';
import { assetSchema, criticalityAssessmentSchema } from './contracts';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupCriticalityFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}

export const alice = () => fixture.alice.id;
export const iso = (time: number) => new Date(time).toISOString();
export const asset = (
  name = 'Boiler 1',
  input: Record<string, unknown> = {},
  owner = alice()
) =>
  createAsset(
    fixture.db,
    owner,
    assetSchema.parse({ name, equipmentType: 'Boiler', ...input }),
    fixture.now()
  );
export const scores = {
  safety: 5,
  environment: 2,
  production: 3,
  cost: 1,
  likelihood: 3,
};
export function assess(
  assetId: string,
  input: Record<string, unknown> = {},
  owner = alice()
) {
  const version =
    getAsset(fixture.db, owner, assetId).criticality?.version ?? 0;
  return assessCriticality(
    fixture.db,
    owner,
    assetId,
    criticalityAssessmentSchema.parse({ ...scores, version, ...input }),
    fixture.now()
  );
}
export const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};
export const events = () =>
  fixture.db
    .prepare(
      "SELECT resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event = 'asset_criticality.assessed' ORDER BY seq"
    )
    .all(alice())
    .map((row) => ({
      resourceId: row.resource_id,
      actorId: row.actor_id,
      ...JSON.parse(String(row.metadata_json)),
    }));
