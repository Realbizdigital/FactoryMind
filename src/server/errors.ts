export class ApiError extends Error {
  allow?: string;
  /** Extra fields for the error body, such as the record a conflict refers to. */
  details?: Record<string, string | number>;
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
export const notFound = () =>
  new ApiError(404, 'NOT_FOUND', 'Resource not found.');
/** A stale optimistic-concurrency version. The stored one lets a client reconcile and retry. */
export function versionConflict(currentVersion: number, message: string) {
  const error = new ApiError(409, 'VERSION_CONFLICT', message);
  error.details = { currentVersion };
  return error;
}
