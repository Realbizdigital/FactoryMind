import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
export const SESSION_COOKIE = 'factorymind_session';
export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const equalSecret = (left: string, right: string) =>
  timingSafeEqual(
    Buffer.from(digest(left), 'hex'),
    Buffer.from(digest(right), 'hex')
  );
function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key))
    )
  );
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt-v1:${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}
export async function verifyPassword(password: string, encoded: string) {
  const parts = encoded.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt-v1') return false;
  const [, salt, expected] = parts;
  if (
    !/^[a-f0-9]{32}$/.test(salt || '') ||
    !/^[a-f0-9]{128}$/.test(expected || '')
  )
    return false;
  const key = await derive(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(key, Buffer.from(expected, 'hex'));
}
export const DUMMY_PASSWORD_HASH =
  'scrypt-v1:' + '0'.repeat(32) + ':' + '0'.repeat(128);
export function readSessionToken(request: Request) {
  const matches = (request.headers.get('cookie') || '')
    .split(';')
    .map((value) => value.trim())
    .filter((value) => value.startsWith(SESSION_COOKIE + '='));
  if (matches.length !== 1) return undefined;
  const token = matches[0].slice(SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}
export function sessionCookie(token: string, maxAge: number, secure: boolean) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
