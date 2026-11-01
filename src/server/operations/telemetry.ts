import { randomUUID, createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import { telemetrySchema, telemetryFiltersSchema } from '../contracts';
import { ApiError } from '../errors';
import { transaction } from '../database';
import { audit } from '../audit';
import { getAsset } from './assets';
import { evaluateAlertRules } from './alert-evaluation';
import { evaluateMeterPlans } from './meter-plans';
export function ingestTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  input: z.infer<typeof telemetrySchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const currentAsset = getAsset(db, userId, assetId);
    const canonical = input.samples.map((sample) => ({
      recordedAt: new Date(sample.recordedAt).toISOString(),
      readings: Object.fromEntries(
        Object.entries(sample.readings).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0
        )
      ),
    }));
    const requestHash = createHash('sha256')
      .update(JSON.stringify(canonical))
      .digest('hex');
    if (input.batchId) {
      const existing = db
        .prepare(
          'SELECT request_hash, accepted FROM telemetry_batches WHERE user_id = ? AND asset_id = ? AND batch_id = ?'
        )
        .get(userId, assetId, input.batchId);
      if (existing) {
        if (existing.request_hash !== requestHash)
          throw new ApiError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'This batch ID was already used for different telemetry.'
          );
        return { accepted: Number(existing.accepted), replayed: true };
      }
      if (
        Number(
          db
            .prepare(
              'SELECT count(*) AS total FROM telemetry_batches WHERE user_id = ?'
            )
            .get(userId)!.total
        ) >= 100000
      )
        throw new ApiError(
          409,
          'STORAGE_LIMIT',
          'Telemetry batch retention limit reached. Ask the operator to prune old batches.'
        );
    }
    if (currentAsset.status === 'retired')
      throw new ApiError(
        409,
        'ASSET_RETIRED',
        'Retired assets cannot receive telemetry.'
      );
    if (
      Number(
        db
          .prepare('SELECT count(*) AS total FROM telemetry WHERE user_id = ?')
          .get(userId)!.total
      ) +
        input.samples.length >
      100000
    )
      throw new ApiError(
        409,
        'STORAGE_LIMIT',
        'Telemetry retention limit reached. Ask the operator to run database pruning.'
      );
    for (const sample of input.samples) {
      const time = Date.parse(sample.recordedAt);
      if (time > now + 300000 || time < now - 366 * 86400000)
        throw new ApiError(
          400,
          'INVALID_TIMESTAMP',
          'Telemetry must be within the past 366 days and no more than five minutes in the future.'
        );
      db.prepare('INSERT INTO telemetry VALUES (?, ?, ?, ?, ?, ?)').run(
        randomUUID(),
        userId,
        assetId,
        new Date(time).toISOString(),
        new Date(now).toISOString(),
        JSON.stringify(sample.readings)
      );
    }
    evaluateAlertRules(db, userId, assetId, canonical, now);
    evaluateMeterPlans(db, userId, assetId, canonical, now);
    audit(
      db,
      userId,
      'telemetry.ingested',
      assetId,
      { samples: input.samples.length },
      now
    );
    if (input.batchId)
      db.prepare('INSERT INTO telemetry_batches VALUES (?, ?, ?, ?, ?, ?)').run(
        userId,
        assetId,
        input.batchId,
        requestHash,
        input.samples.length,
        now
      );
    return { accepted: input.samples.length, replayed: false };
  });
}
export function listTelemetry(
  db: DatabaseSync,
  userId: string,
  assetId: string,
  filters: z.infer<typeof telemetryFiltersSchema>
) {
  getAsset(db, userId, assetId);
  const where = ['user_id = ?', 'asset_id = ?'];
  const args: SQLInputValue[] = [userId, assetId];
  if (filters.since) {
    where.push('recorded_at >= ?');
    args.push(new Date(filters.since).toISOString());
  }
  if (filters.until) {
    where.push('recorded_at <= ?');
    args.push(new Date(filters.until).toISOString());
  }
  const clause = where.join(' AND ');
  return {
    items: db
      .prepare(
        'SELECT * FROM telemetry WHERE ' +
          clause +
          ' ORDER BY recorded_at DESC, id DESC LIMIT ? OFFSET ?'
      )
      .all(...args, filters.limit, filters.offset)
      .map((row) => ({
        id: row.id,
        assetId: row.asset_id,
        recordedAt: row.recorded_at,
        receivedAt: row.received_at,
        readings: JSON.parse(String(row.readings_json)),
      })),
    total: Number(
      db
        .prepare('SELECT count(*) AS total FROM telemetry WHERE ' + clause)
        .get(...args)!.total
    ),
    limit: filters.limit,
    offset: filters.offset,
  };
}
