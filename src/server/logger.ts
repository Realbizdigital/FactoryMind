import pino, { type DestinationStream, type Level } from 'pino';
import { z } from 'zod';
import { ApiError } from './errors';

export type ServiceLog = Pick<pino.Logger, 'info' | 'warn' | 'error'>;
export function createServiceLogger(
  destination?: DestinationStream,
  level: Level = 'info'
) {
  return pino(
    {
      level,
      base: { service: 'factorymind' },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: [
          'password',
          'secret',
          'token',
          'authorization',
          'cookie',
          '*.password',
          '*.secret',
          '*.token',
          'headers.authorization',
          'headers.cookie',
          'req.headers.authorization',
          'req.headers.cookie',
        ],
        remove: true,
      },
    },
    destination
  );
}
const configuredLevel = process.env.LOG_LEVEL || 'info';
const levels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'];
export const logger = createServiceLogger(
  undefined,
  levels.includes(configuredLevel) ? (configuredLevel as Level) : 'info'
);

/** Log only known route shapes; URL parameters and unrecognized paths may contain secrets. */
export function logPath(request: Request) {
  const pathname = new URL(request.url).pathname.replace(/\/$/, '');
  const normalized = pathname.replace(
    /\/[0-9a-f]{8}-[0-9a-f-]{27}(?=\/|$)/gi,
    '/:id'
  );
  const known =
    /^\/api\/v1\/(?:auth\/(?:me|register|login|logout|logout-all|password|tokens(?:\/:id)?)|reports(?:\/(?:import|export|:id))?|assets(?:\/:id(?:\/telemetry(?:\/summary)?)?)?|work-orders(?:\/:id)?|planning\/calculate|summary|audit)$/;
  return known.test(normalized) ? normalized : '/api/v1/:unmatched';
}
export function logMethod(request: Request) {
  return ['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'HEAD', 'OPTIONS'].includes(
    request.method
  )
    ? request.method
    : 'OTHER';
}
export function logFailure(
  log: ServiceLog,
  error: unknown,
  request: Request,
  requestId: string
) {
  const status =
    error instanceof ApiError
      ? error.status
      : error instanceof z.ZodError
        ? 400
        : 500;
  const code =
    error instanceof ApiError
      ? error.code
      : error instanceof z.ZodError
        ? 'VALIDATION_ERROR'
        : 'INTERNAL_ERROR';
  const event = {
    event: 'backend.failure',
    requestId,
    method: logMethod(request),
    path: logPath(request),
    status,
    code,
  };
  if (status >= 500) log.error(event);
  else log.warn(event);
}
