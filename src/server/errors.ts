export class ApiError extends Error {
  allow?: string;
  /** Extra fields for the error body, such as the record a conflict refers to. */
  details?: Record<string, unknown>;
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
