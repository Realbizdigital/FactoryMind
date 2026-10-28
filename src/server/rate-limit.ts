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
export function reserveAnalysis(
  db: DatabaseSync,
  userId: string,
  dailyMaximum: number,
  now = Date.now()
) {
  consumeLimits(
    db,
    userId,
    [
      { scope: 'ai-minute', maximum: 6, windowMs: 60000 },
      { scope: 'ai-day', maximum: dailyMaximum, windowMs: 86400000 },
    ],
    now
  );
}
export function analysisUsage(
  db: DatabaseSync,
  userId: string,
  maximum: number,
  now = Date.now()
) {
  const used = Number(
    db
      .prepare(
        "SELECT count FROM rate_counters WHERE scope = 'ai-day' AND subject = ? AND bucket = ?"
      )
      .get(userId, Math.floor(now / 86400000))?.count || 0
  );
  return {
    used,
    maximum,
    remaining: Math.max(0, maximum - used),
    resetsAt: new Date(
      (Math.floor(now / 86400000) + 1) * 86400000
    ).toISOString(),
  };
}
