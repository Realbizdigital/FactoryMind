export class ApiError extends Error {
  allow?: string;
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
