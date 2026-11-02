import type { DatabaseSync } from 'node:sqlite';
import { audit, withoutActor } from '../../audit';
import { transaction } from '../../database';
import { logger } from '../../logger';
import { nextSlaDue, sweepSlaBreaches } from '../sla';
import { abandonPending } from './queue';
import { errorMessage, runtime, sendDelivery } from './transport';

/** Wait before attempt n + 1 (the first attempt is immediate); six attempts over ~8.6 h. */
export const WEBHOOK_BACKOFF_MS = [60000, 300000, 1800000, 7200000, 21600000];
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_BACKOFF_MS.length + 1;
/** Consecutive deliveries that exhaust their retries before a webhook is disabled. */
export const WEBHOOK_DISABLE_AFTER = 5;
// A claimed delivery is not picked again for this long. The transport's overall deadline
// (10 s) must stay well inside it so a slow endpoint is never sent the same delivery twice.
const LEASE_MS = 60000;
const BATCH = 20;
/** Deliveries per webhook in one batch, so one slow receiver cannot crowd out the rest. */
const PER_WEBHOOK = 2;

/** Attempt one claimed delivery and record the result. */
export async function deliverOne(db: DatabaseSync, id: string, now: number) {
  const row = db
    .prepare(
      "SELECT d.*, h.url, h.secret, h.enabled FROM webhook_deliveries d JOIN webhooks h ON h.id = d.webhook_id WHERE d.id = ? AND d.status = 'pending'"
    )
    .get(id);
  if (!row) return;
  // Claim the delivery: a crash mid-send retries it after the lease.
  const claimed = db
    .prepare(
      "UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_ms = ? WHERE id = ? AND status = 'pending' AND attempts = ?"
    )
    .run(now + LEASE_MS, id, Number(row.attempts)).changes;
  if (!claimed) return;
  const attempts = Number(row.attempts) + 1;
  const { status, error } = await sendDelivery(row, id, now);
  const finished = Date.now();
  try {
    transaction(db, () => {
      const stamp = new Date(Math.max(finished, now)).toISOString();
      const hookId = String(row.webhook_id);
      // A delivery cancelled meanwhile (webhook disabled or deleted) records nothing.
      const update = (sql: string, ...values: (string | number | null)[]) =>
        Number(db.prepare(sql).run(...values, id).changes) === 1;
      if (!error) {
        if (
          !update(
            "UPDATE webhook_deliveries SET status = 'delivered', next_attempt_ms = NULL, response_status = ?, error = NULL, completed_at = ? WHERE id = ? AND status = 'pending'",
            status,
            stamp
          )
        )
          return;
        db.prepare(
          "UPDATE webhooks SET last_delivery_at = ?, last_status = 'delivered', failure_streak = 0 WHERE id = ?"
        ).run(stamp, hookId);
        return;
      }
      if (attempts < WEBHOOK_MAX_ATTEMPTS) {
        update(
          "UPDATE webhook_deliveries SET next_attempt_ms = ?, response_status = ?, error = ? WHERE id = ? AND status = 'pending'",
          now + WEBHOOK_BACKOFF_MS[attempts - 1],
          status,
          error
        );
        return;
      }
      if (
        !update(
          "UPDATE webhook_deliveries SET status = 'failed', next_attempt_ms = NULL, response_status = ?, error = ?, completed_at = ? WHERE id = ? AND status = 'pending'",
          status,
          error,
          stamp
        )
      )
        return;
      db.prepare(
        "UPDATE webhooks SET last_delivery_at = ?, last_status = 'failed', failure_streak = failure_streak + 1 WHERE id = ?"
      ).run(stamp, hookId);
      const streak = Number(
        db
          .prepare('SELECT failure_streak FROM webhooks WHERE id = ?')
          .get(hookId)?.failure_streak ?? 0
      );
      // Read the current state: another delivery or the owner may have disabled it already.
      if (
        streak >= WEBHOOK_DISABLE_AFTER &&
        Number(
          db
            .prepare(
              'UPDATE webhooks SET enabled = 0, version = version + 1, updated_at = ? WHERE id = ? AND enabled = 1'
            )
            .run(stamp, hookId).changes
        ) === 1
      ) {
        abandonPending(
          db,
          hookId,
          'The webhook was disabled after repeated failures.',
          finished
        );
        audit(
          db,
          String(row.user_id),
          'webhook.disabled',
          hookId,
          { failureStreak: streak },
          finished
        );
      }
    });
  } catch (cause) {
    // The webhook may have been deleted while the request was in flight.
    (runtime.config.log ?? logger).warn({
      event: 'webhook.record_failed',
      error: errorMessage(cause),
    });
  }
}

/**
 * Deliver one batch of due deliveries, taking at most two per webhook and the oldest
 * first from each, so every receiver gets a turn. Returns how many were attempted.
 */
export async function dispatchWebhooks(db: DatabaseSync, now = Date.now()) {
  const due = db
    .prepare(
      `SELECT id FROM (
         SELECT id, next_attempt_ms, created_at,
           row_number() OVER (PARTITION BY webhook_id ORDER BY next_attempt_ms, created_at, id) AS turn
         FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_ms <= ?)
       WHERE turn <= ? ORDER BY turn, next_attempt_ms, created_at LIMIT ?`
    )
    .all(now, PER_WEBHOOK, BATCH)
    .map((row) => String(row.id));
  await Promise.all(due.map((id) => deliverOne(db, id, now)));
  return due.length;
}

/** The next time a pending delivery falls due, if any. */
function nextDue(db: DatabaseSync) {
  const value = db
    .prepare(
      "SELECT min(next_attempt_ms) AS due FROM webhook_deliveries WHERE status = 'pending'"
    )
    .get()?.due;
  return value === null || value === undefined ? null : Number(value);
}

/**
 * Deliver due events in the background for this process, then sleep until the next retry
 * or service-level clock falls due. Each round first records the clocks that ran out,
 * since their breaches queue deliveries of their own. Safe to call often: concurrent calls
 * coalesce into one loop per database.
 */
export function scheduleWebhookDispatch(db: DatabaseSync) {
  if (!runtime.config.automatic) return;
  let state = runtime.states.get(db);
  if (!state)
    runtime.states.set(db, (state = { running: false, again: false }));
  if (state.running) {
    state.again = true;
    return;
  }
  const active = state;
  active.running = true;
  // The loop serves every account; it must not attribute its audit entries to whichever
  // request happened to start it.
  withoutActor(() =>
    setImmediate(async () => {
      try {
        do {
          active.again = false;
          // One batch per turn of the event loop, so a long backlog of breaches does not
          // hold up requests.
          while (sweepSlaBreaches(db) > 0)
            await new Promise((resolve) => setImmediate(resolve));
          // Each attempted delivery finishes or moves at least a lease into the future.
          while ((await dispatchWebhooks(db)) > 0);
        } while (active.again);
        const wake = [nextDue(db), nextSlaDue(db)].filter(
          (time) => time !== null
        );
        if (active.timer) clearTimeout(active.timer);
        active.timer = undefined;
        if (wake.length) {
          const due = Math.min(...wake);
          active.timer = setTimeout(
            () => {
              active.timer = undefined;
              scheduleWebhookDispatch(db);
            },
            Math.min(Math.max(due - Date.now(), 0) + 50, 2147483647)
          );
          active.timer.unref?.();
        }
      } catch (cause) {
        // A closed database (shutdown, tests) ends the loop quietly.
        if (db.isOpen)
          (runtime.config.log ?? logger).error({
            event: 'webhook.dispatch_failed',
            error: errorMessage(cause),
          });
      } finally {
        active.running = false;
      }
    })
  );
}
