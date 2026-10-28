import { randomUUID } from 'node:crypto';
import { createApi } from '@/server/api';
import { backendConfig } from '@/server/config';
import { getDatabase } from '@/server/database';
import { errorResponse } from '@/server/http';
import { ApiError } from '@/server/errors';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: Request) {
  try {
    return await createApi(getDatabase(), backendConfig())(request);
  } catch {
    return errorResponse(
      new ApiError(
        503,
        'BACKEND_UNAVAILABLE',
        'The backend is unavailable. Ask the operator to check configuration and database access.'
      ),
      randomUUID()
    );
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
