import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  configureWebhookDispatch,
  createOrder,
  getOrder,
  listSlaTargets,
  patchOrder,
  patchSlaTarget,
  type SlaPriority,
  type WorkOrder,
} from './operations';
import {
  orderPatchSchema,
  orderSchema,
  slaTargetPatchSchema,
} from './contracts';

export const HOUR = 3600000;
export let fixture: Awaited<ReturnType<typeof backendFixture>>;
let restore: () => void;
/** A fresh backend per test, with background dispatch off so clocks run on fixture time. */
export function setupSlaFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    // Clocks are measured on the fixture's time, never by the background dispatcher.
    restore = configureWebhookDispatch({ automatic: false });
  });
  afterEach(() => {
    restore();
    fixture.db.close();
    vi.restoreAllMocks();
  });
}

export const alice = () => fixture.alice.id;
export const iso = (time: number) => new Date(time).toISOString();
export const targets = (owner = alice()) =>
  listSlaTargets(fixture.db, owner).items;
export function setTargets(
  priority: SlaPriority,
  responseHours: number | null,
  resolutionHours: number | null,
  owner = alice()
) {
  const version = targets(owner).find(
    (item) => item.priority === priority
  )!.version;
  return patchSlaTarget(
    fixture.db,
    owner,
    priority,
    slaTargetPatchSchema.parse({ responseHours, resolutionHours, version }),
    fixture.now()
  );
}
export const open = (input: Record<string, unknown>) =>
  createOrder(
    fixture.db,
    alice(),
    orderSchema.parse({ title: 'Pump leaking', ...input }),
    fixture.now()
  );
export const read = (order: WorkOrder) =>
  getOrder(fixture.db, alice(), order.id, fixture.now());
export const patch = (order: WorkOrder, changes: Record<string, unknown>) =>
  patchOrder(
    fixture.db,
    alice(),
    order.id,
    orderPatchSchema.parse({ ...changes, version: read(order).version }),
    { closesPermits: true },
    fixture.now()
  );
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
      'SELECT metadata_json FROM audit_events WHERE user_id = ? AND event = ? ORDER BY seq'
    )
    .all(alice(), event)
    .map((row) => JSON.parse(String(row.metadata_json)));
