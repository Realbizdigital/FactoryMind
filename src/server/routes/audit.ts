import manifest from '../../../package.json';
import * as contract from '../contracts';
import { json } from '../http';
import * as operations from '../operations';
import {
  callerOf,
  search,
  type AuthenticatedContext,
  type Route,
} from '../routing';
import { auditView } from '../teams';
import {
  AUDIT_VERIFY_RATE,
  AUDIT_VERIFY_WORKSPACE_RATE,
  reportWithoutHashes,
  verifyAuditChainInBackground,
} from '../audit';
import { consumeLimits } from '../rate-limit';

/** A page of the audit stream, with its cursor in headers so line formats carry it too. */
function auditStreamResponse(
  context: AuthenticatedContext,
  page: operations.AuditStreamPage,
  format: 'json' | 'ndjson' | 'cef'
) {
  const response =
    format === 'json'
      ? json(page, context.requestId)
      : new Response(
          format === 'ndjson'
            ? operations.auditStreamNdjson(page)
            : operations.auditStreamCef(page, {
                accountId: context.user.id,
                version: manifest.version,
              }),
          {
            headers: {
              'Content-Type':
                format === 'ndjson'
                  ? 'application/x-ndjson; charset=utf-8'
                  : 'text/plain; charset=utf-8',
            },
          }
        );
  response.headers.set('X-Audit-Next', String(page.next));
  response.headers.set('X-Audit-Head', String(page.head));
  return response;
}

/** The account's audit trail: recent events, chain verification and the SIEM stream. */
export const auditRoutes: Route[] = [
  {
    pattern: 'audit',
    operations: {
      GET: {
        access: 'audit:read',
        handle: (context) => {
          const filters = search(context, contract.paginationSchema);
          return json(
            operations.listAudit(
              context.db,
              context.user.id,
              filters.limit,
              filters.offset,
              auditView(context.role)
            ),
            context.requestId
          );
        },
      },
    },
  },

  {
    pattern: 'audit/verify',
    operations: {
      GET: {
        access: 'audit:read',
        handle: async (context) => {
          const { db, user, role, requestId, now } = context;
          consumeLimits(
            db,
            callerOf(context),
            [
              { scope: 'audit-verify', ...AUDIT_VERIFY_RATE },
              {
                scope: 'audit-verify-workspace',
                subject: user.id,
                ...AUDIT_VERIFY_WORKSPACE_RATE,
              },
            ],
            now
          );
          const report = await verifyAuditChainInBackground(db, user.id);
          return json(
            auditView(role).chainHashes ? report : reportWithoutHashes(report),
            requestId
          );
        },
      },
    },
  },
  {
    pattern: 'audit/stream',
    operations: {
      GET: {
        access: 'audit:read',
        handle: (context) => {
          const input = search(context, contract.auditStreamSchema);
          consumeLimits(
            context.db,
            callerOf(context),
            [{ scope: 'audit-stream', ...operations.AUDIT_STREAM_RATE }],
            context.now
          );
          return auditStreamResponse(
            context,
            operations.readAuditStream(
              context.db,
              context.user.id,
              input,
              auditView(context.role)
            ),
            input.format
          );
        },
      },
    },
  },
];
