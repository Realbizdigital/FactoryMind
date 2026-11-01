import { historyCsv } from '@/lib/analysis-history';
import * as contract from '../contracts';
import { json } from '../http';
import * as reports from '../reports';
import { body, search, type Route } from '../routing';

export const reportRoutes: Route[] = [
  {
    pattern: 'reports/import',
    operations: {
      POST: {
        access: 'reports:write',
        handle: async (context) => {
          const input = await body(context, contract.importSchema, 900000);
          return json(
            reports.importReports(
              context.db,
              context.user.id,
              input.records,
              context.now
            ),
            context.requestId
          );
        },
      },
    },
  },
  {
    pattern: 'reports/export',
    operations: {
      GET: {
        access: 'reports:read',
        handle: (context) => {
          const filters = search(context, contract.reportFiltersSchema);
          const page = reports.listReports(
            context.db,
            context.user.id,
            filters,
            true
          );
          return new Response('﻿' + historyCsv(page.items), {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition':
                'attachment; filename="factorymind-server-reports.csv"',
            },
          });
        },
      },
    },
  },
  {
    pattern: 'reports',
    operations: {
      GET: {
        access: 'reports:read',
        handle: (context) =>
          json(
            reports.listReports(
              context.db,
              context.user.id,
              search(context, contract.reportFiltersSchema)
            ),
            context.requestId
          ),
      },
      POST: {
        access: 'reports:write',
        handle: async (context) => {
          const result = reports.createReport(
            context.db,
            context.user.id,
            await body(context, contract.reportCreateSchema, 12000),
            context.now
          );
          return json(
            result.report,
            context.requestId,
            result.created ? 201 : 200
          );
        },
      },
    },
  },
  {
    pattern: 'reports/:id',
    versioned: true,
    operations: {
      GET: {
        access: 'reports:read',
        handle: ({ db, user, params, requestId }) =>
          json(
            reports.getReport(db, user.id, contract.idSchema.parse(params.id)),
            requestId
          ),
      },
      PATCH: {
        access: 'reports:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          return json(
            reports.patchReport(
              context.db,
              context.user.id,
              id,
              await body(context, contract.reportPatchSchema, 12000),
              context.now
            ),
            context.requestId
          );
        },
      },
      DELETE: {
        access: 'reports:write',
        handle: async (context) => {
          const id = contract.idSchema.parse(context.params.id);
          const input = await body(context, contract.versionSchema, 1000);
          reports.deleteReport(
            context.db,
            context.user.id,
            id,
            input.version,
            context.now
          );
          return new Response(null, { status: 204 });
        },
      },
    },
  },
];
