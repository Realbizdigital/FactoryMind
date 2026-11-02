import { afterEach, beforeEach } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { ApiError } from './errors';
import {
  ASSET_LIMIT,
  createAsset,
  importAssets,
  listAssets,
  type ImportRequest,
} from './operations';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, closed afterwards. */
export function setupAssetImportFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
  });
  afterEach(() => fixture.db.close());
}

export const run = (
  csv: string,
  options: Partial<ImportRequest> = {},
  userId = fixture.alice.id
) =>
  importAssets(
    fixture.db,
    userId,
    userId,
    { csv, dryRun: true, ...options },
    fixture.now()
  );
/** The account's assets as "path (type, location, status)", sorted. */
export function tree(userId = fixture.alice.id) {
  const items = listAssets(fixture.db, userId, {
    limit: ASSET_LIMIT,
    offset: 0,
  }).items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const path = (id: string | null): string => {
    const item = id ? byId.get(id) : undefined;
    return item
      ? (item.parentId ? path(item.parentId) + ' / ' : '') + item.name
      : '';
  };
  return items
    .map(
      (item) =>
        `${path(item.id)} (${item.equipmentType}, ${item.location || '-'}, ${item.status})`
    )
    .sort();
}
export const add = (name: string, parentId: string | null = null) =>
  createAsset(
    fixture.db,
    fixture.alice.id,
    {
      name,
      equipmentType: 'Line',
      location: 'Hall A',
      status: 'active',
      parentId,
    },
    fixture.now()
  );
export const events = () =>
  fixture.db
    .prepare(
      'SELECT event, metadata_json FROM audit_events WHERE user_id = ? ORDER BY seq'
    )
    .all(fixture.alice.id)
    .map((row) => [String(row.event), JSON.parse(String(row.metadata_json))]);
export function rejected(work: () => unknown) {
  try {
    work();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the import to be refused.');
}
