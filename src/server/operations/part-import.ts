import type { DatabaseSync } from 'node:sqlite';
import { partSchema, type PartInput } from '../contracts';
import {
  getPart,
  insertPart,
  movementCount,
  partCount,
  PART_LIMIT,
  PART_TRANSACTION_LIMIT,
  writePart,
} from './inventory';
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
 * Columns of a part import. A row is identified by its SKU. initial_quantity is the
 * opening stock of a new part; stock already held changes only through the ledger.
 */
export const PART_IMPORT_COLUMNS = [
  'sku',
  'name',
  'unit',
  'unit_cost',
  'initial_quantity',
  'reorder_point',
  'reorder_quantity',
  'location',
] as const;
type Column = (typeof PART_IMPORT_COLUMNS)[number];
const FIELDS = {
  name: 'name',
  unit: 'unit',
  unit_cost: 'unitCost',
  initial_quantity: 'initialQuantity',
  reorder_point: 'reorderPoint',
  reorder_quantity: 'reorderQuantity',
  location: 'location',
} as const;
const NUMBERS = new Set<Column>([
  'unit_cost',
  'initial_quantity',
  'reorder_point',
  'reorder_quantity',
]);
/** Columns an import can change on a stored part. */
const DETAILS = [
  'name',
  'unit',
  'unit_cost',
  'reorder_point',
  'reorder_quantity',
  'location',
] as const;
type Details = Pick<
  PartInput,
  'name' | 'unit' | 'unitCost' | 'reorderPoint' | 'reorderQuantity' | 'location'
>;
type Stored = Details & { id: string; version: number };
type PartStep =
  | { action: 'create'; input: PartInput }
  | { action: 'update'; part: Stored; next: Details };
const IMPORTED = { source: 'import' };

// SKUs are unique under SQLite's NOCASE, which folds only ASCII letters.
const skuKey = (sku: string) =>
  sku.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
/**
 * A number as a spreadsheet writes it (12.5, -3, 1E+06), without grouping or symbols. The
 * digits after a decimal point can only follow the point, never the digits before it, so
 * a failed match takes time linear in the text rather than quadratic.
 */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
/**
 * Characters of a numeric cell. Spreadsheets write at most 17 significant digits with a
 * sign, point and exponent, so longer cells are refused before any pattern sees them.
 */
const NUMBER_LENGTH = 32;
const NOT_A_NUMBER =
  'Use a plain number such as 12.5, without thousands separators or currency symbols.';

/** Why a numeric cell is not a plain number, or null when it is one. */
function numberIssue(text: string) {
  if (text.length > NUMBER_LENGTH)
    return `Use a number of at most ${NUMBER_LENGTH} characters.`;
  return NUMBER.test(text) && Number.isFinite(Number(text))
    ? null
    : NOT_A_NUMBER;
}

/** Every part of the account by SKU; at most PART_LIMIT. */
function storedParts(db: DatabaseSync, userId: string) {
  const parts = new Map<string, Stored>();
  for (const row of db
    .prepare(
      'SELECT id, sku, name, unit, unit_cost, reorder_point, reorder_quantity, location, version FROM parts WHERE user_id = ?'
    )
    .all(userId))
    parts.set(skuKey(String(row.sku)), {
      id: String(row.id),
      name: String(row.name),
      unit: String(row.unit),
      unitCost: Number(row.unit_cost),
      reorderPoint: Number(row.reorder_point),
      reorderQuantity: Number(row.reorder_quantity),
      location: String(row.location),
      version: Number(row.version),
    });
  return parts;
}

/** The non-blank cells other than the SKU, validated as the API does. */
function readFields(line: ImportLine<Column>) {
  const fields: Partial<Omit<PartInput, 'sku'>> = {};
  for (const column of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
    const text = line.values[column];
    if (!text) continue;
    const issue = NUMBERS.has(column) ? numberIssue(text) : null;
    if (issue) {
      flag(line, column, issue);
      continue;
    }
    const parsed = partSchema.shape[FIELDS[column]].safeParse(
      NUMBERS.has(column) ? Number(text) : text
    );
    if (parsed.success)
      Object.assign(fields, { [FIELDS[column]]: parsed.data });
    else flag(line, column, describeIssue(parsed.error));
  }
  return fields;
}

/**
 * Work out what a part import would do. Each row updates the part with its SKU (compared
 * without case, as SKUs are unique) or creates one, with any initial_quantity received as
 * its opening balance. Blank cells keep stored values and take the API's defaults on
 * creation. Stock of stored parts is never changed: initial_quantity applies only to new
 * parts.
 */
export function planPartImport(
  db: DatabaseSync,
  userId: string,
  csv: string
): ImportPlan<PartStep> {
  const table = readImportTable(csv, PART_IMPORT_COLUMNS, 'sku');
  const stored = storedParts(db, userId);
  const listed = new Map<string, number>();
  const planned = table.lines.map((line) => {
    const fields = readFields(line);
    const sku = partSchema.shape.sku.safeParse(line.values.sku);
    if (!sku.success) {
      flag(line, 'sku', describeIssue(sku.error));
      return { line, step: null };
    }
    const key = skuKey(sku.data);
    const first = listed.get(key);
    if (first === undefined) listed.set(key, line.row);
    else flag(line, 'sku', `Row ${first} already lists ${quote(sku.data)}.`);
    const part = stored.get(key);
    if (part) {
      const next: Details = {
        name: fields.name ?? part.name,
        unit: fields.unit ?? part.unit,
        unitCost: fields.unitCost ?? part.unitCost,
        reorderPoint: fields.reorderPoint ?? part.reorderPoint,
        reorderQuantity: fields.reorderQuantity ?? part.reorderQuantity,
        location: fields.location ?? part.location,
      };
      return { line, step: { action: 'update', part, next } as const };
    }
    if (!line.values.name) flag(line, 'name', 'Required for a new part.');
    const input = partSchema.safeParse({ ...fields, sku: sku.data });
    return {
      line,
      step: input.success
        ? ({ action: 'create', input: input.data } as const)
        : null,
    };
  });

  const creates = planned.flatMap(({ line, step }) =>
    step?.action === 'create' && !line.issues.length
      ? [{ line, input: step.input }]
      : []
  );
  const room = Math.max(0, PART_LIMIT - partCount(db, userId));
  if (creates.length > room)
    flag(
      creates[room].line,
      null,
      `The file creates ${creates.length} parts, but the account has room for ${room} more (the limit is ${PART_LIMIT.toLocaleString('en')}).`
    );
  const openings = creates.filter(
    ({ line, input }) => input.initialQuantity > 0 && !line.issues.length
  );
  const ledgerRoom = Math.max(
    0,
    PART_TRANSACTION_LIMIT - movementCount(db, userId)
  );
  if (openings.length > ledgerRoom)
    flag(
      openings[ledgerRoom].line,
      'initial_quantity',
      `The file records ${openings.length} opening balances, but the stock ledger has room for ${ledgerRoom} more movements (the limit is ${PART_TRANSACTION_LIMIT.toLocaleString('en')}).`
    );

  const rows = planned.map(({ line, step }) => {
    const changes =
      step?.action === 'update'
        ? DETAILS.filter(
            (column) => step.next[FIELDS[column]] !== step.part[FIELDS[column]]
          )
        : [];
    return {
      row: line.row,
      key: clip(line.values.sku),
      action: line.issues.length
        ? ('invalid' as const)
        : step?.action === 'create'
          ? ('create' as const)
          : changes.length
            ? ('update' as const)
            : ('unchanged' as const),
      changes: [...changes],
      issues: line.issues,
    };
  });
  const steps = planned
    .filter(
      (entry, index) =>
        rows[index].action === 'create' || rows[index].action === 'update'
    )
    .map((entry) => entry.step!);
  return {
    kind: 'parts',
    issues: table.issues,
    rows,
    steps,
    fingerprint: steps.map((step) =>
      step.action === 'create'
        ? ['create', skuKey(step.input.sku), step.input]
        : ['update', step.part.id, step.part.version, step.next]
    ),
  };
}

function applyPartSteps(
  db: DatabaseSync,
  userId: string,
  steps: PartStep[],
  now: number
) {
  for (const step of steps) {
    if (step.action === 'create') {
      insertPart(db, userId, step.input, now, IMPORTED);
      continue;
    }
    const old = getPart(db, userId, step.part.id);
    writePart(
      db,
      userId,
      old,
      { ...step.next, sku: old.sku, active: old.active },
      now,
      IMPORTED
    );
  }
}

/** Preview (dryRun) or apply a part import; see runImport. */
export function importParts(
  db: DatabaseSync,
  userId: string,
  caller: string,
  request: ImportRequest,
  now = Date.now()
) {
  return runImport(db, userId, caller, request, now, {
    plan: () => planPartImport(db, userId, request.csv),
    apply: (steps) => applyPartSteps(db, userId, steps, now),
  });
}
