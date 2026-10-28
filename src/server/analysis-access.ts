import { cookies } from 'next/headers';
import { getDatabase } from './database';
import { backendConfig } from './config';
import { userByToken } from './auth';
import { SESSION_COOKIE } from './security';
import { reserveAnalysis } from './rate-limit';
import { ApiError } from './errors';
export function assertAiConfigured() {
  if (!(
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY
  ))
    throw new ApiError(
      503,
      'AI_NOT_CONFIGURED',
      'AI analysis is not configured on this server.'
    );
}
export async function authorizeAnalysis() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token)
    throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to run AI analysis.');
  const db = getDatabase();
  const user = userByToken(db, token);
  if (!user)
    throw new ApiError(
      401,
      'AUTH_REQUIRED',
      'Your session expired. Sign in again.'
    );
  assertAiConfigured();
  reserveAnalysis(db, user.id, backendConfig().dailyAiLimit);
  return user;
}
