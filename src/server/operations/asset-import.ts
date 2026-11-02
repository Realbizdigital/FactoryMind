import type { DatabaseSync } from 'node:sqlite';
import { assetSchema, type AssetInput } from '../contracts';
import {
  ASSET_LIMIT,
  ASSET_MAX_DEPTH,
  insertAsset,
  listAssets,
  updateAsset,
  type Asset,
} from './assets';
import {
  clip,
  describeIssue,
  flag,
  quote,
  readImportTable,
  runImport,
  type ImportLine,
  type ImportPlan,
  type ImportRequest,
} from './imports';

/**
 * Columns of an asset import. A row is identified by its path, the parent path followed
 * by the name, so an import never moves an asset: a different parent is another asset.
 */
export const ASSET_IMPORT_COLUMNS = [
  'name',
  'equipment_type',
  'location',
  'status',
  'parent',
] as const;
type Column = (typeof ASSET_IMPORT_COLUMNS)[number];
const FIELDS = {
  equipment_type: 'equipmentType',
  location: 'location',
  status: 'status',
} as const;
type Fields = { equipmentType: string; location: string; status: string };
type AssetStep =
  | {
      action: 'create';
      depth: number;
      key: string;
      /** A stored parent, or the key of a parent that a row of the file creates. */
      parentId: string | null;
      parentKey: string | null;
      input: Omit<AssetInput, 'parentId'>;
    }
  | { action: 'update'; depth: number; asset: Asset; next: Fields };
const IMPORTED = { source: 'import' };
// Built once: deriving a schema per row costs more than validating the row.
const NEW_ASSET = assetSchema.omit({ parentId: true });

/** Names along a path are compared without case. */
const pathKey = (names: string[]) =>
  JSON.stringify(names.map((name) => name.toLowerCase()));

/** The levels of a parent path such as "Line 1 / Press 3"; null when one is blank. */
function splitPath(text: string) {
  if (!text) return [];
  const levels = text.split('/').map((level) => level.trim());
  return levels.every(Boolean) ? levels : null;
}

/** Every asset of the account by its path from the top of its tree. */
function storedAssets(db: DatabaseSync, userId: string) {
  const page = listAssets(db, userId, { limit: ASSET_LIMIT, offset: 0 });
  const byId = new Map(page.items.map((asset) => [asset.id, asset]));
  const byPath = new Map<string, Asset[]>();
  for (const asset of page.items) {
    const names: string[] = [];
    // Stored trees are at most ASSET_MAX_DEPTH deep; the bound only guards corrupt rows.
    for (
      let current: Asset | undefined = asset;
      current && names.length <= ASSET_MAX_DEPTH;
      current = current.parentId ? byId.get(current.parentId) : undefined
    )
      names.unshift(current.name);
    const key = pathKey(names);
    byPath.set(key, [...(byPath.get(key) ?? []), asset]);
  }
  return { total: page.total, byPath };
}

/** The non-blank cells other than name and parent, validated as the API does. */
function readFields(line: ImportLine<Column>) {
  const fields: Partial<Fields> = {};
  for (const column of ['equipment_type', 'location', 'status'] as const) {
    const text =
      column === 'status'
        ? line.values.status.toLowerCase()
        : line.values[column];
    if (!text) continue;
    const parsed = assetSchema.shape[FIELDS[column]].safeParse(text);
    if (parsed.success) fields[FIELDS[column]] = parsed.data;
    else flag(line, column, describeIssue(parsed.error));
  }
  return fields;
}

/**
 * Work out what an asset import would do. Each row matches the asset at its path, names
 * compared without case, and updates it, or creates one under a parent that is stored or
 * created by another row. Blank cells keep stored values and take the API's defaults on
 * creation, so an import never clears a field. Parents are created before their
 * children whatever the order of the rows.
 */
export function planAssetImport(
  db: DatabaseSync,
  userId: string,
  csv: string
): ImportPlan<AssetStep> {
  const table = readImportTable(csv, ASSET_IMPORT_COLUMNS, 'name');
  const stored = storedAssets(db, userId);
  // Place every row first, so that a row can name a parent listed further down.
  const placed = table.lines.map((line) => {
    const { name, parent } = line.values;
    const levels = splitPath(parent);
    const named = assetSchema.shape.name.safeParse(name);
    if (!name) flag(line, 'name', 'Required.');
    else if (name.includes('/'))
      flag(
        line,
        'name',
        'Names cannot contain "/", which separates the levels of a parent path.'
      );
    else if (!named.success) flag(line, 'name', describeIssue(named.error));
    if (!levels)
      flag(
        line,
        'parent',
        'A level of this path is blank. Separate levels with "/", as in "Line 1 / Press 3".'
      );
    let path =
      named.success && !name.includes('/') && levels ? [...levels, name] : null;
    if (path && path.length > ASSET_MAX_DEPTH) {
      flag(
        line,
        'parent',
        `Asset trees have at most ${ASSET_MAX_DEPTH} levels; this path has ${path.length}.`
      );
      path = null;
    }
    const display = clip(
      [...(levels ?? [parent]), name].filter(Boolean).join(' / ')
    );
    return { line, path, display };
  });
  const listed = new Map<string, number>();
  for (const { line, path, display } of placed) {
    if (!path) continue;
    const first = listed.get(pathKey(path));
    if (first === undefined) listed.set(pathKey(path), line.row);
    else flag(line, 'name', `Row ${first} already lists ${quote(display)}.`);
  }

  const planned = placed.map(({ line, path, display }) => {
    const fields = readFields(line);
    if (!path) return { line, display, step: null };
    const matches = stored.byPath.get(pathKey(path)) ?? [];
    if (matches.length > 1)
      flag(
        line,
        'name',
        `${matches.length} assets are at ${quote(display)}. Rename one so that the row matches a single asset.`
      );
    if (matches.length === 1) {
      const asset = matches[0];
      const next: Fields = {
        equipmentType: fields.equipmentType ?? asset.equipmentType,
        location: fields.location ?? asset.location,
        status: fields.status ?? asset.status,
      };
      return {
        line,
        display,
        step: { action: 'update', depth: path.length, asset, next } as const,
      };
    }
    if (!line.values.equipment_type)
      flag(line, 'equipment_type', 'Required for a new asset.');
    let parentId: string | null = null;
    let parentKey: string | null = null;
    if (path.length > 1) {
      const parentPath = path.slice(0, -1);
      const parents = stored.byPath.get(pathKey(parentPath)) ?? [];
      if (parents.length === 1) parentId = parents[0].id;
      else if (parents.length > 1)
        flag(
          line,
          'parent',
          `${parents.length} assets are at ${quote(parentPath.join(' / '))}. Rename one so that the parent is a single asset.`
        );
      else if (listed.has(pathKey(parentPath))) parentKey = pathKey(parentPath);
      else
        flag(
          line,
          'parent',
          `${quote(parentPath.join(' / '))} is neither in the registry nor in this file.`
        );
    }
    const input = NEW_ASSET.safeParse({ name: path.at(-1), ...fields });
    return {
      line,
      display,
      step:
        matches.length || !input.success
          ? null
          : ({
              action: 'create',
              depth: path.length,
              key: pathKey(path),
              parentId,
              parentKey,
              input: input.data,
            } as const),
    };
  });

  const creates = planned.filter(
    (entry) => entry.step?.action === 'create' && !entry.line.issues.length
  );
  const room = Math.max(0, ASSET_LIMIT - stored.total);
  if (creates.length > room)
    flag(
      creates[room].line,
      null,
      `The file creates ${creates.length} assets, but the account has room for ${room} more (the limit is ${ASSET_LIMIT.toLocaleString('en')}).`
    );

  const rows = planned.map(({ line, display, step }) => {
    const changes =
      step?.action === 'update'
        ? (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).filter(
            (column) => step.next[FIELDS[column]] !== step.asset[FIELDS[column]]
          )
        : [];
    return {
      row: line.row,
      key: display,
      action: line.issues.length
        ? ('invalid' as const)
        : step?.action === 'create'
          ? ('create' as const)
          : changes.length
            ? ('update' as const)
            : ('unchanged' as const),
      changes,
      issues: line.issues,
    };
  });
  const steps = planned
    .filter(
      (entry, index) =>
        rows[index].action === 'create' || rows[index].action === 'update'
    )
    .map((entry) => entry.step!)
    // Parents first; rows of one depth keep the file's order.
    .sort((a, b) => a.depth - b.depth);
  return {
    kind: 'assets',
    issues: table.issues,
    rows,
    steps,
    fingerprint: steps.map((step) =>
      step.action === 'create'
        ? ['create', step.key, step.parentId ?? step.parentKey, step.input]
        : ['update', step.asset.id, step.asset.version, step.next]
    ),
  };
}

function applyAssetSteps(
  db: DatabaseSync,
  userId: string,
  steps: AssetStep[],
  now: number
) {
  const created = new Map<string, string>();
  for (const step of steps) {
    if (step.action === 'update') {
      updateAsset(
        db,
        userId,
        step.asset,
        { ...step.next, name: step.asset.name, parentId: step.asset.parentId },
        now,
        IMPORTED
      );
      continue;
    }
    const parentId =
      step.parentId ??
      (step.parentKey === null ? null : created.get(step.parentKey)!);
    created.set(
      step.key,
      insertAsset(db, userId, { ...step.input, parentId }, now, IMPORTED)
    );
  }
}

/** Preview (dryRun) or apply an asset import; see runImport. */
export function importAssets(
  db: DatabaseSync,
  userId: string,
  caller: string,
  request: ImportRequest,
  now = Date.now()
) {
  return runImport(db, userId, caller, request, now, {
    plan: () => planAssetImport(db, userId, request.csv),
    apply: (steps) => applyAssetSteps(db, userId, steps, now),
  });
}
