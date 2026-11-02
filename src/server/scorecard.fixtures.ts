import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { maintenanceScorecard, type MaintenanceScorecard } from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, closed afterwards. */
export function setupScorecardFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
  });
  afterEach(() => fixture.db.close());
}

/** October 2026 is complete, so it is compared with all of September. */
export const AFTER_OCTOBER = Date.parse('2026-11-02T00:00:00.000Z');
export const october = (now = AFTER_OCTOBER) =>
  maintenanceScorecard(
    fixture.db,
    fixture.alice.id,
    fixture.alice.id,
    { period: 'month', at: '2026-10-15T00:00:00.000Z' },
    now
  );
export const metric = (card: MaintenanceScorecard, key: string) =>
  card.metrics.find((item) => item.key === key)!;
export const facts = (card: MaintenanceScorecard, key: string) =>
  Object.fromEntries(
    metric(card, key).facts.map((fact) => [fact.key, fact.current])
  );
export const t = (value: string) => `2026-${value}:00.000Z`;

export function asset(name: string, createdAt = '2026-01-01T00:00:00.000Z') {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, 'Pump', '', 'active', 1, ?, ?)"
    )
    .run(id, fixture.alice.id, name, createdAt, createdAt);
  return id;
}
export function order(input: {
  type?: 'corrective' | 'preventive' | 'inspection' | null;
  status?: 'open' | 'in_progress' | 'completed' | 'cancelled';
  createdAt: string;
  startedAt?: string;
  /** The first start, kept by the response clock; defaults to startedAt. */
  respondedAt?: string;
  responseDueAt?: string;
  responseBreachedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  dueAt?: string;
  assetId?: string;
  scheduleId?: string;
  estimatedHours?: number;
  scheduledWeek?: string;
}) {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, started_at, completed_at, schedule_id, estimated_hours, scheduled_week, sla_responded_at, sla_response_due_at, sla_response_breached_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Work', '', 'medium', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(
      id,
      fixture.alice.id,
      input.assetId ?? null,
      input.status ?? (input.completedAt ? 'completed' : 'open'),
      input.dueAt ?? null,
      input.type === undefined ? 'corrective' : input.type,
      input.startedAt ?? null,
      input.completedAt ?? null,
      input.scheduleId ?? null,
      input.estimatedHours ?? null,
      input.scheduledWeek ?? null,
      input.respondedAt ?? input.startedAt ?? null,
      input.responseDueAt ?? null,
      input.responseBreachedAt ?? null,
      input.createdAt,
      input.updatedAt ?? input.completedAt ?? input.createdAt
    );
  return id;
}
export function technician(weeklyHours: number, active = true) {
  const stamp = t('01-01T00:00');
  fixture.db
    .prepare(
      'INSERT INTO technicians (id, user_id, member_id, name, weekly_hours, active, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)'
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      `Fitter ${randomUUID()}`,
      weeklyHours,
      active ? 1 : 0,
      stamp,
      stamp
    );
}
export function labor(
  orderId: string,
  performedAt: string,
  hours: number,
  rate = 50
) {
  fixture.db
    .prepare(
      "INSERT INTO labor_entries (id, user_id, work_order_id, technician, performed_at, hours, hourly_rate, note, created_at) VALUES (?, ?, ?, 'Tech', ?, ?, ?, '', ?)"
    )
    .run(
      randomUUID(),
      fixture.alice.id,
      orderId,
      performedAt,
      hours,
      rate,
      performedAt
    );
}
export function schedule(intervalDays: number) {
  const id = randomUUID();
  fixture.db
    .prepare(
      "INSERT INTO maintenance_schedules (id, user_id, asset_id, title, description, priority, maintenance_type, interval_days, lead_days, next_due_at, active, version, created_at, updated_at) VALUES (?, ?, NULL, 'Lubricate', '', 'medium', 'preventive', ?, 0, '2027-01-01T00:00:00.000Z', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
    )
    .run(id, fixture.alice.id, intervalDays);
  return id;
}
