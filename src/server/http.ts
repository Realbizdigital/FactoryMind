import { createHash, randomUUID } from 'node:crypto';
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
  const bytes = await readBody(request, maximum);
  if (!bytes)
    throw new ApiError(400, 'INVALID_JSON', 'A JSON request body is required.');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ApiError(
      400,
      'INVALID_JSON',
      'The request body must contain valid UTF-8 JSON.'
    );
  }
}
/** Like readJson, but a request without a Content-Type or any bytes has no body. */
export async function readOptionalJson(request: Request, maximum = 256000) {
  if (request.headers.has('content-type')) return readJson(request, maximum);
  if ((await readBody(request, maximum))?.byteLength)
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.');
  return undefined;
}
/** The request body, read up to `maximum` bytes whatever Content-Length claims. */
async function readBody(request: Request, maximum: number) {
  if (Number(request.headers.get('content-length')) > maximum)
    throw new ApiError(413, 'BODY_TOO_LARGE', 'Request body is too large.');
  const reader = request.body?.getReader();
  if (!reader) return null;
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
  return Buffer.concat(chunks);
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
/** A value JSON.stringify serializes (it would drop undefined). */
type JsonData = object | string | number | boolean | null;
/** The serialized `data` of each response built by `json`, which its entity tag covers. */
const representations = new WeakMap<Response, string>();
export function json(data: JsonData, requestId: string, status = 200) {
  const representation = JSON.stringify(data);
  const response = new Response(
    `{"data":${representation},"requestId":${JSON.stringify(requestId)}}`,
    { status, headers: { 'Content-Type': 'application/json' } }
  );
  representations.set(response, representation);
  return response;
}
/**
 * The strong entity tag of a response: the SHA-256 of the `data` it was built from (the
 * envelope's requestId differs on every response), or of the whole body, such as an
 * NDJSON audit stream page.
 */
export async function entityTag(response: Response) {
  const representation =
    representations.get(response) ??
    new Uint8Array(await response.clone().arrayBuffer());
  return `"${createHash('sha256').update(representation).digest('hex')}"`;
}
/**
 * The version in `If-Match: W/"v<version>"`, the one form versioned records accept. Only
 * records that read as version 0 until first saved accept `lowest` 0.
 */
export function ifMatchVersion(ifMatch: string, lowest: 0 | 1 = 1) {
  const version = Number(/^W\/"v(0|[1-9]\d{0,15})"$/.exec(ifMatch.trim())?.[1]);
  if (!Number.isSafeInteger(version) || version < lowest)
    throw new ApiError(
      400,
      'INVALID_PRECONDITION',
      'If-Match takes one version tag: W/"v" and the version of the record, such as W/"v3".'
    );
  return version;
}
/** RFC 9110 weak comparison: If-None-Match names the current tag, or is `*`. */
export function notModified(ifNoneMatch: string, tag: string) {
  return (
    ifNoneMatch.trim() === '*' ||
    ifNoneMatch
      .split(',')
      .some((candidate) => candidate.trim().replace(/^W\//, '') === tag)
  );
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
      {
        error: { code: error.code, message: error.message, ...error.details },
        requestId,
      },
      { status: error.status, headers }
    );
  }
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
