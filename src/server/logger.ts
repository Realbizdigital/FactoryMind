import pino, { type DestinationStream, type Level } from 'pino';
import { z } from 'zod';
import { ApiError } from './errors';
import { routeTemplate } from './routes';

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

/** Log only known route templates; URL parameters and unrecognized paths may contain secrets. */
export function logPath(request: Request) {
  return routeTemplate(new URL(request.url).pathname) ?? '/api/v1/:unmatched';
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
