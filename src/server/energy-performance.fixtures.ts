import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { energyFiltersSchema } from './contracts';
import { energyPerformance } from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
export const HOUR = 3600000;
export const DAY = 86400000;
/** A fresh backend per test, with request logs silenced. */
export function setupEnergyPerformanceFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
const iso = (time: number) => new Date(time).toISOString();

export function asset(name: string, userId = fixture.alice.id) {
  const id = randomUUID();
  const stamp = iso(fixture.now() - 365 * DAY);
  fixture.db
    .prepare(
      "INSERT INTO assets (id, user_id, name, equipment_type, location, status, version, created_at, updated_at) VALUES (?, ?, ?, 'Press', '', 'active', 1, ?, ?)"
    )
    .run(id, userId, name, stamp, stamp);
  return id;
}
/** Stored telemetry for an asset, as ingestion would keep it. */
export function samples(
  assetId: string,
  rows: { at: number; readings: Record<string, number> }[]
) {
  const insert = fixture.db.prepare(
    'INSERT INTO telemetry (id, user_id, asset_id, recorded_at, received_at, readings_json) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, ?, ?, ?)'
  );
  fixture.db.exec('BEGIN');
  for (const row of rows)
    insert.run(
      randomUUID(),
      assetId,
      assetId,
      iso(row.at),
      iso(row.at),
      JSON.stringify(row.readings)
    );
  fixture.db.exec('COMMIT');
}
/** A production run with this many good units (and as many in total). */
export function run(assetId: string, start: number, end: number, good: number) {
  fixture.db
    .prepare(
      "INSERT INTO production_runs (id, user_id, asset_id, started_at, ended_at, planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count, downtime_json, notes, version, created_at, updated_at) VALUES (?, (SELECT user_id FROM assets WHERE id = ?), ?, ?, ?, ?, 0, 1, ?, ?, '[]', '', 1, ?, ?)"
    )
    .run(
      randomUUID(),
      assetId,
      assetId,
      iso(start),
      iso(end),
      (end - start) / 60000,
      good,
      good,
      iso(start),
      iso(end)
    );
}
export const analyse = (
  query: Record<string, string>,
  userId = fixture.alice.id
) =>
  energyPerformance(
    fixture.db,
    userId,
    userId,
    energyFiltersSchema.parse(query),
    fixture.now()
  );

// The fixture's clock reads 2026-10-28T00:00Z, so by default the reporting period is
// 30 September to 27 October and the baseline the 56 days from 5 August.
const start = Date.parse('2026-08-05T00:00:00.000Z');
const cycle = [100, 100, 200, 200, 300, 300, 400, 400];
export const unitsOn = (day: number) => cycle[day % 8];
/**
 * Baseline days use 50 + 0.5·units kWh, ±2 kWh in pairs of equal output, so least
 * squares returns exactly b₀ = 50 and b₁ = 0.5; reporting days use 10% less.
 */
const energyOn = (day: number) => {
  const model = 50 + 0.5 * unitsOn(day);
  return day < 56 ? model + (day % 2 ? -2 : 2) : 0.9 * model;
};
/** The compressor's counter restarts from 0 at noon on Sunday 4 October, day 60. */
const RESET = start + 60 * DAY + 12 * HOUR;

/**
 * A press whose meter takes all but 30 kWh a day, which a compressor's meter takes, both
 * read hourly as cumulative counters, and the press's day shift 06:00-14:00.
 */
export function plant() {
  const press = asset('Press A');
  const compressor = asset('Compressor');
  const hourly = (offset: number, share: (day: number) => number) =>
    Array.from({ length: 84 * 24 + 1 }, (_, hour) => {
      const day = Math.floor(hour / 24);
      let total = offset;
      for (let past = 0; past < day; past += 1) total += share(past);
      if (day < 84) total += (share(day) * (hour % 24)) / 24;
      return { at: start + hour * HOUR, value: total };
    });
  samples(
    press,
    hourly(1000, (day) => energyOn(day) - 30).map(({ at, value }) => ({
      at,
      readings: { energy_kwh: value, temperature: 40 },
    }))
  );
  let restart = 0;
  samples(
    compressor,
    hourly(5000, () => 30).map(({ at, value }) => {
      if (at === RESET) restart = value;
      return { at, readings: { energy_kwh: value - restart } };
    })
  );
  for (let day = 0; day < 84; day += 1)
    run(
      press,
      start + day * DAY + 6 * HOUR,
      start + day * DAY + 14 * HOUR,
      unitsOn(day)
    );
  // A test run on the compressor: output only when the compressor's runs count.
  run(compressor, start + 3 * DAY, start + 3 * DAY + HOUR, 999);
  return { press, compressor };
}
