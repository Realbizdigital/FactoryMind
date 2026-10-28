import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './database';
import { ApiError } from './errors';
export function consumeLimits(
  db: DatabaseSync,
  subject: string,
  limits: { scope: string; maximum: number; windowMs: number }[],
  now = Date.now()
) {
  transaction(db, () => {
    for (const limit of limits) {
      const bucket = Math.floor(now / limit.windowMs);
      const expires = (bucket + 1) * limit.windowMs;
      const current = db
        .prepare(
          'SELECT count FROM rate_counters WHERE scope = ? AND subject = ? AND bucket = ?'
        )
        .get(limit.scope, subject, bucket);
      if (current && Number(current.count) >= limit.maximum)
        throw new ApiError(
          429,
          'RATE_LIMITED',
          'Request budget exhausted. Try again after the reset.',
          Math.max(1, Math.ceil((expires - now) / 1000))
        );
      db.prepare(
        'INSERT INTO rate_counters VALUES (?, ?, ?, 1, ?) ON CONFLICT(scope, subject, bucket) DO UPDATE SET count = count + 1'
      ).run(limit.scope, subject, bucket, expires);
    }
  });
}
