import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './database';
import { ApiError } from './errors';

/**
 * A budget of `maximum` uses per fixed window. A limit with its own `subject` counts
 * against that instead of the request's, such as a workspace ceiling over callers' budgets.
 */
type Limit = {
  scope: string;
  maximum: number;
  windowMs: number;
  subject?: string;
};

/** Count one use against every limit, or none when any is exhausted (429 RATE_LIMITED). */
export function consumeLimits(
  db: DatabaseSync,
  subject: string,
  limits: Limit[],
  now = Date.now()
) {
  transaction(db, () => {
    for (const limit of limits) {
      const counted = limit.subject ?? subject;
      const bucket = Math.floor(now / limit.windowMs);
      const expires = (bucket + 1) * limit.windowMs;
      const current = db
        .prepare(
          'SELECT count FROM rate_counters WHERE scope = ? AND subject = ? AND bucket = ?'
        )
        .get(limit.scope, counted, bucket);
      if (current && Number(current.count) >= limit.maximum)
        throw new ApiError(
          429,
          'RATE_LIMITED',
          'Request budget exhausted. Try again after the reset.',
          Math.max(1, Math.ceil((expires - now) / 1000))
        );
      db.prepare(
        'INSERT INTO rate_counters VALUES (?, ?, ?, 1, ?) ON CONFLICT(scope, subject, bucket) DO UPDATE SET count = count + 1'
      ).run(limit.scope, counted, bucket, expires);
    }
  });
}
