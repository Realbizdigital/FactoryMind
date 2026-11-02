import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { parseCsv } from '@/lib/csv';
import { audit } from '../audit';
import { transaction } from '../database';
import { ApiError } from '../errors';
import { consumeLimits } from '../rate-limit';

/** Data rows one import may hold, below the header row. */
export const IMPORT_ROW_LIMIT = 1000;
/** Issues a report lists; its summary counts every one. */
export const IMPORT_ISSUE_LIMIT = 500;
/**
 * Applied imports per caller (an API token, or a signed-in person in any workspace) and
 * hour. One holds the database's write lock for up to a few hundred milliseconds and
 * audits up to 2,000 changes, so it is budgeted apart from the API's per-request limit.
 * A refused import plans the whole file under the lock too, so it counts.
 */
export const IMPORT_APPLY_RATE = { maximum: 30, windowMs: 3600000 };
/**
 * Applied imports per workspace and hour from every caller together, since the changes
 * all land in the workspace's one audit chain. It is four callers' budgets, so no one
 * member or token can use it up for the others.
 */
export const IMPORT_APPLY_WORKSPACE_RATE = { maximum: 120, windowMs: 3600000 };
/**
 * Dry runs per caller and hour. One plans a full file in a tenth of a second or so and
 * writes nothing, so the budget is generous: four previews for every import applied.
 */
export const IMPORT_PREVIEW_RATE = { maximum: 120, windowMs: 3600000 };
// Parsing stops past this many cells in a row, far more than any import has columns.
const CELL_LIMIT = 64;

export type ImportKind = 'assets' | 'parts';
export type ImportRequest = {
  csv: string;
  dryRun: boolean;
  /** The planHash of the dry run that was reviewed. */
  planHash?: string;
};
/** A problem with the file (row null), its header (row 1) or one cell or row. */
export type ImportIssue = {
  row: number | null;
  field: string | null;
  message: string;
};
export type ImportAction = 'create' | 'update' | 'unchanged' | 'invalid';
export type ImportRow = {
  row: number;
  /** The asset path or part SKU as written in the file. */
  key: string;
  action: ImportAction;
  /** Columns an update changes. */
  changes: string[];
};
export type ImportReport = {
  kind: ImportKind;
  dryRun: boolean;
  applied: boolean;
  summary: Record<ImportAction, number> & { rows: number; issues: number };
  rows: ImportRow[];
  issues: ImportIssue[];
  /** Identifies the writes the import makes; null while it has issues. */
  planHash: string | null;
};

/** A data row by column, every cell trimmed, blank and missing cells as ''. */
export type ImportLine<C extends string> = {
  row: number;
  values: Record<C, string>;
  issues: ImportIssue[];
};
export function flag(
  line: { row: number; issues: ImportIssue[] },
  field: string | null,
  message: string
) {
  line.issues.push({ row: line.row, field, message });
}

/** Text from the file inside a message, cut short so a message stays short. */
export function quote(text: string) {
  return '"' + (text.length > 40 ? text.slice(0, 39) + '…' : text) + '"';
}
/** A row's key as shown in the report, bounded like a long name would be. */
export function clip(text: string) {
  return text.length > 200 ? text.slice(0, 199) + '…' : text;
}

// "Unit cost", "unit-cost" and "UnitCost" all name the unit_cost column.
const headerKey = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

/**
 * Read an import file: a header row naming `columns` (in any order, `key` required),
 * then up to IMPORT_ROW_LIMIT data rows. A problem with the file or its header is
 * returned alone, with no rows, since the columns cannot be trusted. Columns with a blank
 * header are ignored, but a value under one is an issue for its row, not lost silently.
 */
export function readImportTable<C extends string>(
  csv: string,
  columns: readonly C[],
  key: C
): { lines: ImportLine<C>[]; issues: ImportIssue[] } {
  const parsed = parseCsv(csv, {
    records: IMPORT_ROW_LIMIT + 1,
    fields: CELL_LIMIT,
  });
  if (parsed.error)
    return {
      lines: [],
      issues: [
        {
          row:
            parsed.error.code === 'TOO_MANY_RECORDS' ? null : parsed.error.row,
          field: null,
          message:
            parsed.error.code === 'TOO_MANY_RECORDS'
              ? `An import takes at most ${IMPORT_ROW_LIMIT.toLocaleString('en')} rows below the header. Split the file.`
              : parsed.error.message,
        },
      ],
    };
  const [header, ...records] = parsed.records;
  if (!header)
    return {
      lines: [],
      issues: [
        {
          row: null,
          field: null,
          message:
            'The file is empty. Its first row must name the columns, as the template does.',
        },
      ],
    };
  const separator = ['\t', ';'].find((character) =>
    header.cells[0].includes(character)
  );
  // Spreadsheets copy cells as tab-separated text, and Excel saves semicolon-separated
  // "CSV" in regions where the comma is the decimal mark.
  if (header.cells.length === 1 && separator)
    return {
      lines: [],
      issues: [
        {
          row: header.row,
          field: null,
          message: `The header row is one cell with columns separated by ${separator === ';' ? 'semicolons' : 'tabs'}. Save the sheet as comma-separated CSV (in Excel, "CSV UTF-8 (Comma delimited)") and use that file.`,
        },
      ],
    };
  const issues: ImportIssue[] = [];
  const known = new Map(columns.map((column) => [headerKey(column), column]));
  const positions = new Map<C, number>();
  header.cells.forEach((cell, index) => {
    if (!cell.trim()) return;
    const column = known.get(headerKey(cell));
    if (!column)
      issues.push({
        row: header.row,
        field: null,
        message: `Unknown column ${quote(cell.trim())}. The columns are ${columns.join(', ')}.`,
      });
    else if (positions.has(column))
      issues.push({
        row: header.row,
        field: column,
        message: `The ${column} column appears more than once.`,
      });
    else positions.set(column, index);
  });
  if (!positions.has(key))
    issues.push({
      row: header.row,
      field: key,
      message: `The ${key} column is required.`,
    });
  if (issues.length) return { lines: [], issues };
  if (!records.length)
    return {
      lines: [],
      issues: [
        {
          row: null,
          field: null,
          message: 'The file has no rows below the header.',
        },
      ],
    };
  const named = new Set(positions.values());
  return {
    issues: [],
    lines: records.map((record) => {
      const line: ImportLine<C> = {
        row: record.row,
        values: Object.fromEntries(
          columns.map((column) => [
            column,
            (record.cells[positions.get(column) ?? -1] ?? '').trim(),
          ])
        ) as Record<C, string>,
        issues: [],
      };
      const stray = record.cells.findIndex(
        (cell, index) => !named.has(index) && cell.trim() !== ''
      );
      if (stray !== -1)
        flag(
          line,
          null,
          `Cell ${stray + 1} has a value but its column has no name in the header.`
        );
      return line;
    }),
  };
}

/**
 * A field's first validation problem in words a spreadsheet user can act on. Fields are
 * validated by the same schemas as the API, so the limits match.
 */
export function describeIssue(error: z.ZodError) {
  const issue = error.issues[0];
  const limit = (value: number | bigint) =>
    Number(value).toLocaleString('en', { maximumFractionDigits: 3 });
  if (issue.code === 'too_big')
    return issue.origin === 'string'
      ? `Use at most ${limit(issue.maximum)} characters.`
      : `Use at most ${limit(issue.maximum)}.`;
  // Imported text fields need at least one character, so too short means blank.
  if (issue.code === 'too_small')
    return issue.origin === 'string'
      ? 'Required.'
      : issue.inclusive
        ? `Use at least ${limit(issue.minimum)}.`
        : `Use more than ${limit(issue.minimum)}.`;
  if (issue.code === 'invalid_value')
    return `Use ${issue.values.slice(0, -1).join(', ')} or ${String(issue.values.at(-1))}.`;
  return issue.message;
}

/** What an importer worked out from a file: a report row per data row and the writes. */
export type ImportPlan<S> = {
  kind: ImportKind;
  /** Problems with the file or its header, which leave no rows. */
  issues: ImportIssue[];
  rows: (ImportRow & { issues: ImportIssue[] })[];
  /** The writes of the rows without issues, in the order to make them. */
  steps: S[];
  /** Each write with the version of what it changes, so planHash moves with either. */
  fingerprint: unknown[];
};

function report(
  plan: ImportPlan<unknown>,
  dryRun: boolean,
  applied: boolean
): ImportReport {
  const issues = [...plan.issues, ...plan.rows.flatMap((row) => row.issues)];
  const count = (action: ImportAction) =>
    plan.rows.filter((row) => row.action === action).length;
  return {
    kind: plan.kind,
    dryRun,
    applied,
    summary: {
      rows: plan.rows.length,
      create: count('create'),
      update: count('update'),
      unchanged: count('unchanged'),
      invalid: count('invalid'),
      issues: issues.length,
    },
    rows: plan.rows.map(({ row, key, action, changes }) => ({
      row,
      key,
      action,
      changes,
    })),
    issues: issues.slice(0, IMPORT_ISSUE_LIMIT),
    planHash: issues.length
      ? null
      : createHash('sha256')
          .update(JSON.stringify([plan.kind, plan.fingerprint]))
          .digest('hex'),
  };
}

/**
 * Run an import. A dry run only plans. Otherwise planning runs again inside one
 * transaction with the writes, so they are made from what is stored at that moment, all
 * or nothing: any issue answers 400 IMPORT_INVALID, and a planHash from a dry run that no
 * longer matches the plan answers 409 PLAN_CHANGED, with nothing written either way.
 * Either counts against the budgets of the `caller` (see IMPORT_APPLY_RATE).
 */
export function runImport<S>(
  db: DatabaseSync,
  userId: string,
  caller: string,
  request: ImportRequest,
  now: number,
  importer: {
    plan: () => ImportPlan<S>;
    apply: (steps: S[]) => void;
  }
) {
  if (request.dryRun) {
    consumeLimits(
      db,
      caller,
      [{ scope: 'import-preview', ...IMPORT_PREVIEW_RATE }],
      now
    );
    return report(importer.plan(), true, false);
  }
  // Counted in their own transaction first, so refused imports use the budgets too.
  consumeLimits(
    db,
    caller,
    [
      { scope: 'import-apply', ...IMPORT_APPLY_RATE },
      {
        scope: 'import-apply-workspace',
        subject: userId,
        ...IMPORT_APPLY_WORKSPACE_RATE,
      },
    ],
    now
  );
  return transaction(db, () => {
    const plan = importer.plan();
    const checked = report(plan, false, false);
    if (!checked.planHash) {
      const error = new ApiError(
        400,
        'IMPORT_INVALID',
        `The file has ${checked.summary.issues === 1 ? '1 issue' : `${checked.summary.issues} issues`}, so nothing was imported.`
      );
      error.details = { issues: checked.issues };
      throw error;
    }
    if (request.planHash && request.planHash !== checked.planHash)
      throw new ApiError(
        409,
        'PLAN_CHANGED',
        `The ${plan.kind} changed since the dry run, so the import would not make the changes you reviewed. Nothing was imported; review a new dry run.`
      );
    importer.apply(plan.steps);
    if (plan.steps.length)
      audit(
        db,
        userId,
        'import.applied',
        null,
        {
          kind: plan.kind,
          created: checked.summary.create,
          updated: checked.summary.update,
          unchanged: checked.summary.unchanged,
        },
        now
      );
    return { ...checked, applied: true };
  });
}
