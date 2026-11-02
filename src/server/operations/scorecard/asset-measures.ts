import type { DatabaseSync } from 'node:sqlite';
import { combineRuns } from '@/lib/oee';
import type { BookedCost } from '../costs';
import { correctiveReliability } from '../reliability';
import { EPSILON, percent, reading, type Span, YEAR } from './readings';

/** MTTR and MTBF exactly as the reliability report defines them for the same window. */
export function reliability(db: DatabaseSync, userId: string, span: Span) {
  // A period that began this very millisecond has no time to measure yet.
  const corrective =
    span.from < span.to
      ? correctiveReliability(db, userId, span.since, span.until)
      : null;
  return {
    mttr: reading(
      corrective?.mttrHours ?? null,
      {
        repairs: corrective?.repairsCompleted ?? 0,
        medianHours: corrective?.medianRepairHours ?? null,
      },
      'No corrective work on an asset was completed in this period.'
    ),
    mtbf: reading(
      corrective?.mtbfHours ?? null,
      {
        failures: corrective?.failures ?? 0,
        availabilityPercent: corrective?.availabilityPercent ?? null,
      },
      'No failure was reported in this period.'
    ),
  };
}

export function oee(db: DatabaseSync, userId: string, span: Span) {
  const runs = db
    .prepare(
      'SELECT planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count FROM production_runs WHERE user_id = ? AND started_at >= ? AND started_at <= ?'
    )
    .all(userId, span.since, span.until)
    .map((row) => ({
      plannedMinutes: Number(row.planned_minutes),
      downtimeMinutes: Number(row.downtime_minutes),
      idealCycleSeconds: Number(row.ideal_cycle_seconds),
      totalCount: Number(row.total_count),
      goodCount: Number(row.good_count),
    }));
  const figures = combineRuns(runs);
  return reading(
    figures.oeePercent,
    {
      runs: runs.length,
      availabilityPercent: figures.availabilityPercent,
      performancePercent: figures.performancePercent,
      qualityPercent: figures.qualityPercent,
    },
    'No production run started in this period.'
  );
}

export function cost(rows: BookedCost[]) {
  const sum = (pick: (row: BookedCost) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const parts = sum((row) => row.parts);
  const labor = sum((row) => row.labor);
  return reading(parts + labor, {
    partsCost: parts,
    laborCost: labor,
    laborHours: sum((row) => row.hours),
  });
}

/**
 * A part's balance at an instant: the balance after its last movement up to then, or 0.
 * Finding the latest time first and then the latest row at that time keeps the lookup on
 * the part's own ledger index. Left to choose, SQLite walks the account's movements by
 * date instead, which takes seconds at the ledger limit and gets worse when an import or
 * a receipt dates many movements alike.
 */
const balanceAt = (instant: string) =>
  `coalesce((SELECT t.balance_after FROM part_transactions t INDEXED BY part_transactions_part WHERE t.user_id = p.user_id AND t.part_id = p.id AND t.created_at = (SELECT max(m.created_at) FROM part_transactions m WHERE m.user_id = p.user_id AND m.part_id = p.id AND m.created_at <= ${instant}) ORDER BY t.rowid DESC LIMIT 1), 0)`;

/**
 * Stock value, turns and stock-outs from the stock ledger. Values use each part's
 * current average cost, as the ledger does not keep past averages.
 */
export function stores(db: DatabaseSync, userId: string, span: Span) {
  const stockAt = (instant: string) => {
    const rows = db
      .prepare(
        `SELECT p.unit_cost, ${balanceAt('?')} AS balance FROM parts p WHERE p.user_id = ?`
      )
      .all(instant, userId)
      .map((row) => ({
        value: Number(row.balance) * Number(row.unit_cost),
        held: Number(row.balance) > EPSILON,
      }));
    return {
      value: rows.reduce((sum, row) => sum + row.value, 0),
      parts: rows.filter((row) => row.held).length,
    };
  };
  const opening = stockAt(new Date(span.from - 1).toISOString());
  const closing = stockAt(span.until);
  const issued = Number(
    db
      .prepare(
        "SELECT coalesce(sum(-quantity * unit_cost), 0) AS value FROM part_transactions WHERE user_id = ? AND kind IN ('issue','return') AND created_at >= ? AND created_at <= ?"
      )
      .get(userId, span.since, span.until)!.value
  );
  const average = (opening.value + closing.value) / 2;
  // A stocked part ran out when it had nothing at the start (or when it was added during
  // the period) or a movement in the period emptied it.
  const stocked = db
    .prepare(
      `SELECT ${balanceAt('max(p.created_at, ?)')} AS opening, EXISTS (SELECT 1 FROM part_transactions t WHERE t.user_id = p.user_id AND t.part_id = p.id AND t.created_at >= ? AND t.created_at <= ? AND t.balance_after <= ?) AS emptied FROM parts p WHERE p.user_id = ? AND p.active = 1 AND p.reorder_point > 0 AND p.created_at <= ?`
    )
    .all(span.since, span.since, span.until, EPSILON, userId, span.until);
  const out = stocked.filter(
    (row) => Number(row.opening) <= EPSILON || Number(row.emptied) === 1
  ).length;
  return {
    inventoryValue: reading(closing.value, { partsInStock: closing.parts }),
    inventoryTurns: reading(
      average > 0
        ? (issued * YEAR) / (span.to - span.from + 1) / average
        : null,
      { issuedValue: issued, averageValue: average },
      'No stock was held in this period.'
    ),
    stockOuts: reading(
      percent(out, stocked.length),
      { partsOut: out, stockedParts: stocked.length },
      'No active part has a reorder point.'
    ),
  };
}
