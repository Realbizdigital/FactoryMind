import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from './errors';
import type { BackendConfig } from './config';
export function requireOrigin(request: Request, config: BackendConfig) {
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
    request.headers.get('origin') !== config.origin
  )
    throw new ApiError(
      403,
      'ORIGIN_REJECTED',
      'State-changing requests require the configured application Origin.'
    );
}
export async function readJson(
  request: Request,
  maximum = 256000
): Promise<unknown> {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get('content-type') || ''
    )
  )
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.');
  if (Number(request.headers.get('content-length')) > maximum)
    throw new ApiError(413, 'BODY_TOO_LARGE', 'Request body is too large.');
  const reader = request.body?.getReader();
  if (!reader)
    throw new ApiError(400, 'INVALID_JSON', 'A JSON request body is required.');
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new ApiError(413, 'BODY_TOO_LARGE', 'Request body is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    );
  } catch {
    throw new ApiError(
      400,
      'INVALID_JSON',
      'The request body must contain valid UTF-8 JSON.'
    );
  }
}
export function query(request: Request) {
  const params = new URL(request.url).searchParams;
  const result = Object.fromEntries(params);
  if (Object.keys(result).length !== [...params.keys()].length)
    throw new ApiError(
      400,
      'INVALID_QUERY',
      'Duplicate query parameters are not supported.'
    );
  return result;
}
export function allow(request: Request, methods: string[]) {
  if (!methods.includes(request.method)) {
    const error = new ApiError(
      405,
      'METHOD_NOT_ALLOWED',
      'This method is not supported.'
    );
    error.allow = methods.join(', ');
    throw error;
  }
}
export function json(data: unknown, requestId: string, status = 200) {
  return Response.json({ data, requestId }, { status });
}
export function errorResponse(error: unknown, requestId = randomUUID()) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': requestId,
  });
  if (error instanceof z.ZodError)
    return Response.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Check the request fields.',
          fields: error.flatten().fieldErrors,
        },
        requestId,
      },
      { status: 400, headers }
    );
  if (error instanceof ApiError) {
    if (error.code === 'INVALID_TOKEN')
      headers.set(
        'WWW-Authenticate',
        'Bearer realm="FactoryMind", error="invalid_token"'
      );
    if (error.code === 'INSUFFICIENT_SCOPE')
      headers.set(
        'WWW-Authenticate',
        'Bearer realm="FactoryMind", error="insufficient_scope"'
      );
    if (error.retryAfter) headers.set('Retry-After', String(error.retryAfter));
    if (error.allow) headers.set('Allow', error.allow);
    return Response.json(
      { error: { code: error.code, message: error.message }, requestId },
      { status: error.status, headers }
    );
  }
  console.error(
    JSON.stringify({
      event: 'backend.request_failed',
      requestId,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    })
  );
  return Response.json(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'The request could not be completed.',
      },
      requestId,
    },
    { status: 500, headers }
  );
}
