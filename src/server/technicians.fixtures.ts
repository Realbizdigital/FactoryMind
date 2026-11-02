import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { createCraft, createTechnician, listTechnicians } from './operations';
import { technicianFiltersSchema, technicianSchema } from './contracts';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupTechnicianFixture() {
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
export const craft = (name: string, owner = alice()) =>
  createCraft(fixture.db, owner, { name }, fixture.now());
export const technician = (input: Record<string, unknown>, owner = alice()) =>
  createTechnician(
    fixture.db,
    owner,
    technicianSchema.parse(input),
    fixture.now()
  );
export const list = (filters: Record<string, unknown> = {}, owner = alice()) =>
  listTechnicians(fixture.db, owner, technicianFiltersSchema.parse(filters));
/** Make `user` a member of Alice's workspace. */
export function join(user: { id: string }, role = 'technician') {
  const stamp = new Date(fixture.now()).toISOString();
  fixture.db
    .prepare(
      'INSERT INTO workspace_members (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(alice(), user.id, role, stamp, stamp);
}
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
export const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};
