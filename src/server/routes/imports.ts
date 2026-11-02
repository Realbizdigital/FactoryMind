import { csvText, IMPORT_CSV_LIMIT } from '@/lib/csv';
import * as contract from '../contracts';
import { json } from '../http';
import {
  ASSET_IMPORT_COLUMNS,
  importAssets,
  importParts,
  PART_IMPORT_COLUMNS,
} from '../operations';
import { body, callerOf, type Route } from '../routing';

// JSON escaping and UTF-8 can take three bytes for a character of CSV text.
const BODY_LIMIT = 3 * IMPORT_CSV_LIMIT + 100000;

/** A header row to fill in, with a byte-order mark so spreadsheets read UTF-8. */
function template(columns: readonly string[], filename: string) {
  return new Response('\uFEFF' + csvText([[...columns]]) + '\r\n', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

export const importRoutes: Route[] = [
  {
    pattern: 'imports/assets',
    operations: {
      POST: {
        access: 'assets:write',
        handle: async (context) =>
          json(
            importAssets(
              context.db,
              context.user.id,
              callerOf(context),
              await body(context, contract.csvImportSchema, BODY_LIMIT),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'imports/assets/template',
    operations: {
      GET: {
        access: 'assets:write',
        handle: () =>
          template(ASSET_IMPORT_COLUMNS, 'factorymind-assets-template.csv'),
      },
    },
  },
  {
    pattern: 'imports/parts',
    operations: {
      POST: {
        access: 'inventory:write',
        handle: async (context) =>
          json(
            importParts(
              context.db,
              context.user.id,
              callerOf(context),
              await body(context, contract.csvImportSchema, BODY_LIMIT),
              context.now
            ),
            context.requestId
          ),
      },
    },
  },
  {
    pattern: 'imports/parts/template',
    operations: {
      GET: {
        access: 'inventory:write',
        handle: () =>
          template(PART_IMPORT_COLUMNS, 'factorymind-parts-template.csv'),
      },
    },
  },
];
