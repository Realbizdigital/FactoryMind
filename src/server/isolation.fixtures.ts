import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  closePermit,
  createAsset,
  createOrder,
  getIsolationProcedure,
  getPermit,
  issuePermit,
  patchIsolationProcedure,
  recordIsolationStep,
  type Permit,
} from './operations';
import {
  assetSchema,
  isolationProcedurePatchSchema,
  isolationStepSchema,
  orderSchema,
  permitSchema,
} from './contracts';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupIsolationFixture() {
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
export const POINTS = [
  {
    energyType: 'electrical',
    location: 'MCC-3, bucket 12',
    method: 'Open the main breaker, fit a personal lock and tag',
    verification: 'Press start at the local station; the press does not move',
  },
  {
    energyType: 'pneumatic',
    location: 'Supply valve V-7',
    method: 'Close and lock the valve, open the bleed',
    verification: 'Gauge PI-7 reads 0 bar',
  },
  {
    energyType: 'gravity',
    location: 'Ram',
    method: 'Lower the ram onto the safety blocks',
    verification: 'The ram rests on both blocks',
  },
];
export const asset = (name = 'Press 4', owner = alice()) =>
  createAsset(
    fixture.db,
    owner,
    assetSchema.parse({ name, equipmentType: 'Press' }),
    fixture.now()
  );
export function procedure(
  assetId: string,
  points: unknown[] = POINTS,
  owner = alice()
) {
  return patchIsolationProcedure(
    fixture.db,
    owner,
    assetId,
    isolationProcedurePatchSchema.parse({
      points,
      version: getIsolationProcedure(fixture.db, owner, assetId).version,
    }),
    fixture.now()
  );
}
export const order = (
  assetId: string | null,
  title = 'Replace die',
  owner = alice()
) =>
  createOrder(
    fixture.db,
    owner,
    orderSchema.parse({ title, assetId }),
    fixture.now()
  );
export const issue = (workOrderId: string, note = '', owner = alice()) =>
  issuePermit(
    fixture.db,
    owner,
    permitSchema.parse({ workOrderId, note }),
    fixture.now()
  );
export const current = (permit: { id: string }) =>
  getPermit(fixture.db, alice(), permit.id);
export const record = (
  permit: { id: string },
  position: number,
  step: string,
  by = 'Ana Ruiz'
) =>
  recordIsolationStep(
    fixture.db,
    alice(),
    permit.id,
    isolationStepSchema.parse({
      position,
      step,
      by,
      version: current(permit).version,
    }),
    fixture.now()
  );
export const close = (permit: { id: string }) =>
  closePermit(
    fixture.db,
    alice(),
    permit.id,
    { version: current(permit).version },
    fixture.now()
  );
/** Apply and verify every point of a permit, in order. */
export function isolate(permit: Permit) {
  for (const point of permit.isolations) {
    record(permit, point.position, 'applied');
    record(permit, point.position, 'verified');
  }
  return current(permit);
}
export const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};
export const events = (event: string) =>
  fixture.db
    .prepare(
      'SELECT resource_id, metadata_json FROM audit_events WHERE user_id = ? AND event = ? ORDER BY seq'
    )
    .all(alice(), event)
    .map((row) => ({
      resourceId: row.resource_id,
      metadata: JSON.parse(String(row.metadata_json)),
    }));
export const run = (sql: string, ...values: (string | number)[]) =>
  fixture.db.prepare(sql).run(...values);
