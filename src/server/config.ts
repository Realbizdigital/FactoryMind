import path from 'node:path';
export type BackendConfig = {
  origin: string;
  secureCookies: boolean;
  registrationToken: string;
  dailyAiLimit: number;
  sessionHours: number;
};
function positive(name: string, fallback: number, max: number) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`Invalid ${name} configuration.`);
  return value;
}
export function backendConfig(): BackendConfig {
  const origin = new URL(process.env.APP_ORIGIN || 'http://localhost:9002');
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new Error('APP_ORIGIN must be an HTTP(S) origin without a path.');
  if (
    process.env.NODE_ENV === 'production' &&
    origin.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  )
    throw new Error('Production APP_ORIGIN requires HTTPS outside localhost.');
  const registrationToken = process.env.FACTORYMIND_REGISTRATION_TOKEN || '';
  if (registrationToken && registrationToken.length < 32)
    throw new Error('Registration token must have at least 32 characters.');
  return {
    origin: origin.origin,
    secureCookies: origin.protocol === 'https:',
    registrationToken,
    dailyAiLimit: positive('AI_DAILY_LIMIT', 100, 10000),
    sessionHours: positive('SESSION_HOURS', 8, 168),
  };
}
export function databasePath() {
  return path.resolve(
    process.env.FACTORYMIND_DB_PATH || './data/factorymind.sqlite'
  );
}
