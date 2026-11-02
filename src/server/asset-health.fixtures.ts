import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import type { AssetHealth } from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export let NOW: number;
/** A fresh backend per test, with `NOW` set to its clock. */
export function setupAssetHealthFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    NOW = fixture.now();
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}

export const DAY = 86400000;
const HOUR = 3600000;
export const MINUTE = 60000;
export const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

export function asset(
  name: string,
  options: {
    status?: string;
    type?: string;
    parentId?: string | null;
    createdDaysAgo?: number;
    userId?: string;
  } = {}
) {
  const id = randomUUID();
  const created = ago(options.createdDaysAgo ?? 400);
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, '', ?, 1, ?, ?, ?)"
    )
    .run(
      id,
      options.userId ?? fixture.alice.id,
      name,
      options.type ?? 'Pump',
      options.status ?? 'active',
      created,
      created,
      options.parentId ?? null
    );
  return id;
}

export function order(
  assetId: string,
  options: {
    type: string;
    status: string;
    createdDaysAgo: number;
    startedDaysAgo?: number;
    completedDaysAgo?: number;
    dueDaysAgo?: number;
    updatedDaysAgo?: number;
    userId?: string;
    /** The ISO week the order is scheduled for. */
    week?: string;
    /** Service-level clocks: when the response and resolution are due, and the response came. */
    responseDueDaysAgo?: number;
    respondedDaysAgo?: number;
    resolutionDueDaysAgo?: number;
  }
) {
  const at = (days: number | undefined) =>
    days === undefined ? null : ago(days);
  fixture.db
    .prepare(
      "INSERT INTO work_orders (id, user_id, asset_id, title, description, priority, status, due_at, maintenance_type, started_at, completed_at, version, created_at, updated_at, scheduled_week, sla_response_due_at, sla_responded_at, sla_resolution_due_at) VALUES (?, ?, ?, 'Seeded', '', 'medium', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      randomUUID(),
      options.userId ?? fixture.alice.id,
      assetId,
      options.status,
      at(options.dueDaysAgo),
      options.type,
      at(options.startedDaysAgo),
      at(options.completedDaysAgo),
      ago(options.createdDaysAgo),
      at(
        options.updatedDaysAgo ??
          options.completedDaysAgo ??
          options.createdDaysAgo
      ),
      options.week ?? null,
      at(options.responseDueDaysAgo),
      at(options.respondedDaysAgo),
      at(options.resolutionDueDaysAgo)
    );
}

export function alert(
  assetId: string,
  options: {
    severity: 'warning' | 'critical';
    openedDaysAgo: number;
    acknowledgedDaysAgo?: number;
    resolvedDaysAgo?: number;
    userId?: string;
  }
) {
  const at = (days: number | undefined) =>
    days === undefined ? null : ago(days);
  const status =
    options.resolvedDaysAgo !== undefined
      ? 'resolved'
      : options.acknowledgedDaysAgo !== undefined
        ? 'acknowledged'
        : 'open';
  fixture.db
    .prepare(
      "INSERT INTO alerts (id, user_id, rule_id, asset_id, work_order_id, rule_name, metric, operator, threshold, severity, status, first_value, last_value, peak_value, occurrences, first_seen_at, last_seen_at, cleared_at, acknowledged_at, resolved_at, version, created_at, updated_at) VALUES (?, ?, NULL, ?, NULL, 'Seeded', 'temperature', 'gt', 80, ?, ?, 90, 90, 90, 1, ?, ?, NULL, ?, ?, 1, ?, ?)"
    )
    .run(
      randomUUID(),
      options.userId ?? fixture.alice.id,
      assetId,
      options.severity,
      status,
      ago(options.openedDaysAgo),
      ago(options.openedDaysAgo),
      at(options.acknowledgedDaysAgo),
      at(options.resolvedDaysAgo),
      ago(options.openedDaysAgo),
      ago(options.openedDaysAgo)
    );
}

/**
 * One sample every `every` milliseconds, an hour by default, the newest `endHoursAgo`
 * hours ago.
 */
export function samples(
  assetId: string,
  readings: Record<string, unknown>[],
  endHoursAgo: number,
  every = HOUR
) {
  const insert = fixture.db.prepare(
    'INSERT INTO telemetry (id, user_id, asset_id, recorded_at, received_at, readings_json) VALUES (?, ?, ?, ?, ?, ?)'
  );
  readings.forEach((reading, index) => {
    const at = new Date(
      NOW - endHoursAgo * HOUR - (readings.length - 1 - index) * every
    ).toISOString();
    insert.run(
      randomUUID(),
      fixture.alice.id,
      assetId,
      at,
      at,
      JSON.stringify(reading)
    );
  });
}

export const component = (health: AssetHealth, key: string) =>
  health.components.find((entry) => entry.key === key)!;
export const summary = (health: AssetHealth) =>
  health.components.map((entry) => [entry.key, entry.value, entry.driver]);
