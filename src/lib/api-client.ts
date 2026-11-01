export class BackendRequestError extends Error {
  constructor(
    message: string,
    public status: number,
    public requestId?: string,
    /** The API error code, such as MFA_REQUIRED. */
    public code?: string
  ) {
    super(message);
  }
}
export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json();
  if (!response.ok)
    throw new BackendRequestError(
      payload.error?.message || 'The server request failed.',
      response.status,
      payload.requestId,
      payload.error?.code
    );
  return payload.data as T;
}
export const ACCOUNT_EVENT = 'factorymind:account';
export type AccountUser = {
  id: string;
  name: string;
  email: string;
  createdAt: string;
};
