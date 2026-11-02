import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';

/**
 * The production smoke harness: an isolated database and localhost server (or an
 * explicitly isolated external one), its lifecycle and the API request helper.
 */
export const exec = promisify(execFile);
export const root = process.cwd();
export const external = process.argv[2] === '--url' ? process.argv[3] : null;
if (external && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(external))
  throw new Error(
    'Smoke tests may target only an explicitly isolated localhost HTTP server.'
  );
export const directory = external
  ? null
  : await mkdtemp(path.join(tmpdir(), 'factorymind-smoke-'));
export const invitation = external
  ? process.env.FACTORYMIND_SMOKE_INVITATION
  : randomBytes(32).toString('hex');
if (!invitation) throw new Error('An isolated server invitation is required.');
// The container job runs without a metrics secret, so its endpoint must stay hidden.
export const metricsToken = external ? '' : randomBytes(32).toString('hex');
/** The URL of a free localhost port for the server this run starts. */
async function localUrl() {
  const portServer = createServer();
  portServer.listen(0, '127.0.0.1');
  await once(portServer, 'listening');
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  return `http://127.0.0.1:${port}`;
}
export const url = external ?? (await localUrl());
export const env = {
  ...process.env,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  APP_ORIGIN: url,
  PORT: new URL(url).port,
  HOSTNAME: '127.0.0.1',
  FACTORYMIND_REGISTRATION_TOKEN: invitation,
  FACTORYMIND_REGISTRATION_TOKEN_FILE: '',
  FACTORYMIND_DB_PATH: directory ? path.join(directory, 'source.sqlite') : '',
  FACTORYMIND_METRICS_TOKEN: metricsToken,
  FACTORYMIND_METRICS_TOKEN_FILE: '',
  // Exercise encryption at rest in the production build.
  FACTORYMIND_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  FACTORYMIND_ENCRYPTION_KEY_FILE: '',
  FACTORYMIND_ENCRYPTION_PREVIOUS_KEY: '',
  FACTORYMIND_ENCRYPTION_PREVIOUS_KEY_FILE: '',
};
let child;
let tail = '';
export async function start() {
  child = spawn(process.execPath, ['scripts/start.mjs'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      tail = (tail + chunk).slice(-10000);
    });
  child.on('error', (error) => {
    tail += error.message;
  });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`Production server exited: ${tail}`);
    try {
      if (
        (await fetch(url + '/api/ready', { signal: AbortSignal.timeout(2000) }))
          .ok
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Production server did not become ready: ${tail}`);
}
export async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}
/** The session cookie `request` sends, switched by checks that act as another person. */
export const session = { cookie: '' };
export async function request(
  resource,
  { method = 'GET', body, bearer, noAuth = false, origin } = {}
) {
  const headers = {};
  if (!noAuth && !bearer && session.cookie) headers.Cookie = session.cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (!bearer) headers.Origin = origin ?? url;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url + '/api/v1' + resource, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
  const issued = response.headers.get('set-cookie');
  if (issued) session.cookie = issued.split(';')[0];
  const payload = response.status === 204 ? null : await response.json();
  return { response, data: payload?.data, error: payload?.error };
}
