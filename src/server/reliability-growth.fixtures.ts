import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { growthFiltersSchema } from './contracts';
import { reliabilityGrowth } from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export const HOUR = 3600000;
export const DAY = 86400000;
/** A fresh backend per test, with request logs silenced. */
export function setupReliabilityGrowthFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
export const iso = (time: number) => new Date(time).toISOString();
export const start = Date.parse('2025-01-01T00:00:00.000Z');
export const at = (hours: number) => start + Math.round(hours * HOUR);
/** An asset registered `hours` after the start. */
export function asset(
  name: string,
  equipmentType = 'Pump',
  hours = 0,
  userId = ''
) {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'active', 1, ?, ?)"
    )
    .run(
      id,
      userId || fixture.alice.id,
      name,
      equipmentType,
      iso(at(hours)),
      iso(at(hours))
    );
  return id;
}
/** A completed order on the asset's account, reported (or, when planned, started) and completed at these hours. */
export function order(
  assetId: string,
  maintenanceType: string | null,
  reported: number,
  completed = reported,
  problemCode: string | null = null
) {
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, maintenance_type, problem_code, started_at, completed_at, version, created_at, updated_at) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, 'Seeded', '', 'medium', 'completed', ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      assetId,
      assetId,
      maintenanceType,
      problemCode,
      iso(at(reported)),
      iso(at(completed)),
      iso(at(reported)),
      iso(at(completed))
    );
}
export const growth = (query: Record<string, string>) =>
  reliabilityGrowth(
    fixture.db,
    fixture.alice.id,
    growthFiltersSchema.parse(query),
    fixture.now()
  );
export const window = (hours: number) => ({
  since: iso(start),
  until: iso(at(hours)),
});
