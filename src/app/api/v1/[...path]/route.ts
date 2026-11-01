import { randomUUID } from 'node:crypto';
import { createApi } from '@/server/api';
import { backendConfig } from '@/server/config';
import { getDatabase } from '@/server/database';
import { errorResponse } from '@/server/http';
import { ApiError } from '@/server/errors';
import { logger, logFailure, logMethod, logPath } from '@/server/logger';
import { recordRequest, registry } from '@/server/metrics';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: Request) {
  try {
    return await createApi(getDatabase(), backendConfig())(request);
  } catch {
    const requestId = randomUUID();
    const error = new ApiError(
      503,
      'BACKEND_UNAVAILABLE',
      'The backend is unavailable. Ask the operator to check configuration and database access.'
    );
    logFailure(logger, error, request, requestId);
    recordRequest(registry, logMethod(request), logPath(request), 503, 0);
    return errorResponse(error, requestId);
  }
}
export {
  handle as GET,
  handle as POST,
  handle as PATCH,
  handle as DELETE,
  handle as PUT,
  handle as OPTIONS,
};
