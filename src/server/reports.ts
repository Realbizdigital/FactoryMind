import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { recordSchema, type AnalysisRecord } from '@/lib/analysis-history';
import type { z } from 'zod';
import {
  reportCreateSchema,
  reportPatchSchema,
  type ReportFilters,
} from './contracts';
import { ApiError, notFound } from './errors';
import { transaction } from './database';
import { audit } from './audit';
export type ServerReport = AnalysisRecord & {
  updatedAt: string;
  version: number;
};
function report(row: Record<string, unknown>): ServerReport {
  return {
    ...recordSchema.parse({
      id: row.id,
      createdAt: row.created_at,
      kind: row.kind,
      title: row.title,
      summary: row.summary,
      metrics: JSON.parse(String(row.metrics_json)),
      status: row.status,
    }),
    version: Number(row.version),
    updatedAt: String(row.updated_at),
  };
}
export function getReport(db: DatabaseSync, userId: string, id: string) {
  const row = db
    .prepare('SELECT * FROM reports WHERE id = ? AND user_id = ?')
    .get(id, userId);
  if (!row) throw notFound();
  return report(row);
}
export function listReports(
  db: DatabaseSync,
  userId: string,
  filters: ReportFilters,
  exportAll = false
) {
  const where = ['user_id = ?'];
  const values: SQLInputValue[] = [userId];
  for (const key of ['kind', 'status'] as const)
    if (filters[key]) {
      where.push(key + ' = ?');
      values.push(filters[key]!);
    }
  if (filters.search) {
    where.push("instr(lower(title || ' ' || summary), lower(?)) > 0");
    values.push(filters.search);
  }
  if (filters.since) {
    where.push('substr(created_at, 1, 10) >= ?');
    values.push(filters.since);
  }
  if (filters.until) {
    where.push('substr(created_at, 1, 10) <= ?');
    values.push(filters.until);
  }
  const clause = where.join(' AND ');
  const total = Number(
    db
      .prepare('SELECT count(*) AS total FROM reports WHERE ' + clause)
      .get(...values)!.total
  );
  const items = db
    .prepare(
      'SELECT * FROM reports WHERE ' +
        clause +
        ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
    )
    .all(
      ...values,
      exportAll ? 5000 : filters.limit,
      exportAll ? 0 : filters.offset
    )
    .map(report);
  return {
    items,
    total,
    limit: exportAll ? 5000 : filters.limit,
    offset: exportAll ? 0 : filters.offset,
    nextOffset:
      !exportAll && filters.offset + items.length < total
        ? filters.offset + items.length
        : null,
  };
}
function insert(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof reportCreateSchema>,
  now: number,
  imported?: AnalysisRecord
) {
  if (input.clientId) {
    const existing = db
      .prepare('SELECT * FROM reports WHERE user_id = ? AND client_id = ?')
      .get(userId, input.clientId);
    if (existing) {
      const value = report(existing);
      if (
        value.kind !== input.kind ||
        value.title !== input.title ||
        value.summary !== input.summary ||
        JSON.stringify(value.metrics) !== JSON.stringify(input.metrics)
      )
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This client ID was already used for different report content.'
        );
      return { report: value, created: false };
    }
  }
  if (
    Number(
      db
        .prepare('SELECT count(*) AS total FROM reports WHERE user_id = ?')
        .get(userId)!.total
    ) >= 5000
  )
    throw new ApiError(
      409,
      'STORAGE_LIMIT',
      'The 5000-report account limit was reached. Export and remove unneeded reports.'
    );
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  if (imported && Date.parse(imported.createdAt) > now + 300000)
    throw new ApiError(
      400,
      'INVALID_TIMESTAMP',
      'Imported report timestamps cannot be more than five minutes in the future.'
    );
  db.prepare(
    'INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
  ).run(
    id,
    userId,
    input.clientId || null,
    imported ? new Date(imported.createdAt).toISOString() : stamp,
    stamp,
    input.kind,
    input.title,
    input.summary,
    JSON.stringify(input.metrics),
    imported?.status || 'new'
  );
  audit(
    db,
    userId,
    imported ? 'report.imported' : 'report.created',
    id,
    { kind: input.kind },
    now
  );
  return { report: getReport(db, userId, id), created: true };
}
export function createReport(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof reportCreateSchema>,
  now = Date.now()
) {
  return transaction(db, () => insert(db, userId, input, now));
}
export function importReports(
  db: DatabaseSync,
  userId: string,
  records: AnalysisRecord[],
  now = Date.now()
) {
  return transaction(db, () => {
    let imported = 0;
    let skipped = 0;
    for (const record of records) {
      const result = insert(
        db,
        userId,
        {
          kind: record.kind,
          title: record.title,
          summary: record.summary,
          metrics: record.metrics,
          clientId: record.id,
        },
        now,
        record
      );
      if (result.created) imported++;
      else skipped++;
    }
    return { imported, skipped };
  });
}
export function patchReport(
  db: DatabaseSync,
  userId: string,
  id: string,
  input: z.infer<typeof reportPatchSchema>,
  now = Date.now()
) {
  return transaction(db, () => {
    const old = getReport(db, userId, id);
    if (old.version !== input.version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This report changed. Reload before editing.'
      );
    db.prepare(
      'UPDATE reports SET title = ?, summary = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ? AND version = ?'
    ).run(
      input.title ?? old.title,
      input.summary ?? old.summary,
      input.status ?? old.status,
      new Date(now).toISOString(),
      id,
      userId,
      input.version
    );
    audit(
      db,
      userId,
      'report.updated',
      id,
      { version: old.version + 1, status: input.status ?? old.status },
      now
    );
    return getReport(db, userId, id);
  });
}
export function deleteReport(
  db: DatabaseSync,
  userId: string,
  id: string,
  version: number,
  now = Date.now()
) {
  transaction(db, () => {
    const old = getReport(db, userId, id);
    if (old.version !== version)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'This report changed. Reload before deleting.'
      );
    db.prepare('DELETE FROM reports WHERE id = ? AND user_id = ?').run(
      id,
      userId
    );
    audit(db, userId, 'report.deleted', id, {}, now);
  });
}
