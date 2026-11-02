import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, lstat, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHmac, randomUUID, randomBytes } from 'node:crypto';
import { collect, initialState } from './audit-collector.mjs';

const exec = promisify(execFile);
const root = process.cwd();
const external = process.argv[2] === '--url' ? process.argv[3] : null;
if (external && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(external))
  throw new Error(
    'Smoke tests may target only an explicitly isolated localhost HTTP server.'
  );
const directory = external
  ? null
  : await mkdtemp(path.join(tmpdir(), 'factorymind-smoke-'));
const invitation = external
  ? process.env.FACTORYMIND_SMOKE_INVITATION
  : randomBytes(32).toString('hex');
if (!invitation) throw new Error('An isolated server invitation is required.');
// The container job runs without a metrics secret, so its endpoint must stay hidden.
const metricsToken = external ? '' : randomBytes(32).toString('hex');
const portServer = createServer();
let url = external;
if (!url) {
  portServer.listen(0, '127.0.0.1');
  await once(portServer, 'listening');
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  url = `http://127.0.0.1:${port}`;
}
const env = {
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
async function start() {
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
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}
/** RFC 6238 code for a base32 secret, as an authenticator app computes it. */
function totp(secret, now) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const character of secret)
    bits += alphabet.indexOf(character).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    '0'
  );
}
let cookie = '';
async function request(
  resource,
  { method = 'GET', body, bearer, noAuth = false, origin } = {}
) {
  const headers = {};
  if (!noAuth && !bearer && cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (!bearer) headers.Origin = origin ?? url;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url + '/api/v1' + resource, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
  const session = response.headers.get('set-cookie');
  if (session) cookie = session.split(';')[0];
  const payload = response.status === 204 ? null : await response.json();
  return { response, data: payload?.data, error: payload?.error };
}
try {
  if (!external) await start();
  const health = await fetch(url + '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('x-powered-by'), null);
  const specification = await (await fetch(url + '/api/openapi')).json();
  assert.ok(specification.paths['/api/v1/auth/tokens']);
  assert.equal(
    (await request('/assets', { noAuth: true })).response.status,
    401
  );
  const email = `smoke-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString('hex');
  assert.equal(
    (
      await request('/auth/register', {
        method: 'POST',
        body: {
          email,
          name: 'Release smoke fixture',
          password,
          registrationToken: invitation,
        },
      })
    ).response.status,
    201
  );
  const signedIn = await request('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(signedIn.response.status, 200);
  assert.match(
    signedIn.response.headers.get('set-cookie'),
    /HttpOnly; SameSite=Lax/
  );
  const asset = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke motor', equipmentType: 'Motor' },
  });
  assert.equal(asset.response.status, 201);
  const id = asset.data.id;
  const bearing = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke bearing', equipmentType: 'Bearing', parentId: id },
  });
  assert.equal(bearing.response.status, 201);
  const tree = await request(`/assets/${bearing.data.id}/hierarchy`);
  assert.deepEqual(
    tree.data.ancestors.map((item) => item.name),
    ['Smoke motor']
  );
  assert.equal(
    (
      await request(`/assets/${id}`, {
        method: 'PATCH',
        body: { parentId: bearing.data.id, version: 1 },
      })
    ).response.status,
    409
  );
  assert.equal(
    (
      await request('/assets', {
        method: 'POST',
        origin: 'https://foreign.example',
        body: { name: 'Denied', equipmentType: 'Motor' },
      })
    ).response.status,
    403
  );
  const issued = await request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Smoke collector',
      password,
      expiresInDays: 1,
      assetId: id,
      scopes: ['assets:read', 'telemetry:read', 'telemetry:write'],
    },
  });
  assert.equal(issued.response.status, 201);
  const bearer = issued.data.secret;
  assert.equal((await request('/assets', { bearer })).data.total, 1);
  assert.equal(
    (
      await request('/assets', {
        bearer,
        method: 'POST',
        body: { name: 'Denied', equipmentType: 'Motor' },
      })
    ).response.status,
    403
  );
  const rule = await request('/alert-rules', {
    method: 'POST',
    body: {
      assetId: id,
      name: 'Smoke temperature',
      metric: 'temperature',
      operator: 'gt',
      threshold: 40,
    },
  });
  assert.equal(rule.response.status, 201);
  const batch = {
    batchId: randomUUID(),
    samples: [
      { recordedAt: new Date().toISOString(), readings: { temperature: 30 } },
      { recordedAt: new Date().toISOString(), readings: { temperature: 50 } },
    ],
  };
  assert.equal(
    (
      await request(`/assets/${id}/telemetry`, {
        method: 'POST',
        bearer,
        body: batch,
      })
    ).data.replayed,
    false
  );
  assert.equal(
    (
      await request(`/assets/${id}/telemetry`, {
        method: 'POST',
        bearer,
        body: batch,
      })
    ).data.replayed,
    true
  );
  const summary = await request(
    `/assets/${id}/telemetry/summary?metric=temperature`,
    { bearer }
  );
  assert.equal(summary.data.totals.count, 2);
  assert.equal(summary.data.totals.average, 40);
  const screening = await request(
    `/assets/${id}/telemetry/anomalies?metric=temperature`,
    { bearer }
  );
  assert.equal(screening.data.sampleCount, 2);
  assert.equal(screening.data.baseline.method, 'insufficient');
  const exported = await fetch(url + '/api/v1/account/export', {
    headers: { Cookie: cookie },
  });
  assert.equal(exported.status, 200);
  // Opened as a plain link, so no browser cache may keep it.
  assert.equal(exported.headers.get('cache-control'), 'no-store');
  assert.equal(exported.headers.get('etag'), null);
  const portable = await exported.json();
  assert.equal(portable.format, 'factorymind.account-export');
  assert.equal(portable.assets.length, 2);
  const scrape = await fetch(url + '/api/metrics', {
    headers: metricsToken ? { Authorization: 'Bearer ' + metricsToken } : {},
  });
  if (metricsToken) {
    assert.equal(scrape.status, 200);
    assert.match(
      await scrape.text(),
      /factorymind_http_requests_total\{method="POST",route="\/api\/v1\/alert-rules",status="201"\} 1/
    );
    assert.equal((await fetch(url + '/api/metrics')).status, 401);
  } else assert.equal(scrape.status, 404);
  const shiftEnd = Date.now() - 60000;
  const production = await request('/production-runs', {
    method: 'POST',
    body: {
      assetId: id,
      startedAt: new Date(shiftEnd - 8 * 3600000).toISOString(),
      endedAt: new Date(shiftEnd).toISOString(),
      plannedMinutes: 480,
      downtimeMinutes: 60,
      downtimeReasons: [{ reason: 'Changeover', minutes: 45 }],
      idealCycleSeconds: 30,
      totalCount: 700,
      goodCount: 665,
    },
  });
  assert.equal(production.response.status, 201);
  assert.equal(production.data.oee.oeePercent, 69.27);
  const oee = await request('/oee');
  assert.equal(oee.data.runCount, 1);
  assert.equal(oee.data.downtime[0].reason, 'Changeover');
  // Energy performance: an energy counter read over the last hours has no whole day
  // yet, so there is no baseline model, but its readings and the shift's run are found.
  const metered = await request(`/assets/${id}/telemetry`, {
    method: 'POST',
    bearer,
    body: {
      samples: [3, 2, 1].map((hoursAgo, index) => ({
        recordedAt: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
        readings: { energy_kwh: 1000 + 40 * index },
      })),
    },
  });
  assert.equal(metered.data.accepted, 3);
  const today = new Date().toISOString().slice(0, 10);
  const energy = await request(
    `/energy/performance?assetIds=${id}&metric=energy_kwh&reportingEnd=${today}`
  );
  assert.equal(energy.response.status, 200);
  assert.equal(energy.data.status, 'insufficient-data');
  assert.equal(energy.data.reason, 'too-few-days');
  assert.equal(energy.data.parameters.baseline.days, 56);
  assert.equal(energy.data.daily.length, 84);
  assert.equal(energy.data.data.assets[0].readings, 3);
  assert.equal(energy.data.data.output[0].runs, 1);
  // The collector's token is bound to its asset and holds no production scope.
  assert.equal(
    (
      await request(`/energy/performance?assetIds=${id}&metric=energy_kwh`, {
        bearer,
      })
    ).response.status,
    404
  );
  assert.equal(
    (
      await request(
        `/energy/performance?assetIds=${id}&metric=energy_kwh&reportingEnd=2099-01-01`
      )
    ).error.code,
    'INVALID_DATE_RANGE'
  );
  const part = await request('/parts', {
    method: 'POST',
    body: {
      sku: 'SMOKE-1',
      name: 'Smoke bearing',
      unitCost: 10,
      initialQuantity: 4,
      reorderPoint: 5,
    },
  });
  assert.equal(part.response.status, 201);
  assert.equal(part.data.belowReorderPoint, true);
  const receipt = await request(`/parts/${part.data.id}/transactions`, {
    method: 'POST',
    body: { kind: 'receive', quantity: 4, unitCost: 14 },
  });
  assert.equal(receipt.data.part.unitCost, 12);
  const job = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke repair', assetId: id, maintenanceType: 'corrective' },
  });
  const booked = await request(`/work-orders/${job.data.id}/parts`, {
    method: 'POST',
    body: { partId: part.data.id, quantity: 2 },
  });
  assert.equal(booked.data.totals.partsCost, 24);
  const logged = await request(`/work-orders/${job.data.id}/labor`, {
    method: 'POST',
    body: { technician: 'Smoke', hours: 1.5, hourlyRate: 40 },
  });
  assert.equal(logged.data.totals.totalCost, 84);
  assert.equal((await request('/maintenance-costs')).data.totals.totalCost, 84);
  // The scorecard reads the same records back: this month's cost and reactive repair,
  // and OEE for the month the run started in, which may be the previous one.
  const scorecard = await request('/reports/scorecard');
  assert.equal(scorecard.response.status, 200);
  const kpi = (card, key) => card.metrics.find((item) => item.key === key);
  assert.equal(scorecard.data.metrics.length, 14);
  assert.equal(kpi(scorecard.data, 'maintenanceCost').value, 84);
  assert.equal(kpi(scorecard.data, 'reactiveWork').value, 100);
  const runMonth = await request(
    '/reports/scorecard?' +
      new URLSearchParams({ at: production.data.startedAt })
  );
  assert.equal(kpi(runMonth.data, 'oee').value, 69.27);
  // Purchasing: draft from the reorder suggestion, place it, receive it into stock.
  const gasket = await request('/parts', {
    method: 'POST',
    body: {
      sku: 'SMOKE-2',
      name: 'Smoke gasket',
      unitCost: 8,
      initialQuantity: 1,
      reorderPoint: 3,
      reorderQuantity: 5,
    },
  });
  const suggested = await request('/purchase-orders/from-reorder', {
    method: 'POST',
    body: { supplier: 'Smoke supplies' },
  });
  assert.equal(suggested.response.status, 201);
  assert.deepEqual(
    suggested.data.lines.map((line) => [line.sku, line.quantity]),
    [['SMOKE-2', 5]]
  );
  const placed = await request(`/purchase-orders/${suggested.data.id}`, {
    method: 'PATCH',
    body: { status: 'ordered', version: suggested.data.version },
  });
  assert.equal(placed.data.status, 'ordered');
  const covered = await request(`/parts/${gasket.data.id}`);
  assert.equal(covered.data.onOrder, 5);
  assert.equal(covered.data.reorderNeeded, false);
  const receipts = `/purchase-orders/${suggested.data.id}/receipts`;
  const lineId = suggested.data.lines[0].id;
  const firstDelivery = {
    lines: [{ lineId, quantity: 2 }],
    version: placed.data.version,
  };
  const partial = await request(receipts, {
    method: 'POST',
    body: firstDelivery,
  });
  assert.equal(partial.data.status, 'partially_received');
  // A retried receipt carries the old version and is refused, not posted twice.
  const replayed = await request(receipts, {
    method: 'POST',
    body: firstDelivery,
  });
  assert.equal(replayed.response.status, 409);
  assert.equal(replayed.error.code, 'VERSION_CONFLICT');
  const delivered = await request(receipts, {
    method: 'POST',
    body: { lines: [{ lineId, quantity: 3 }], version: partial.data.version },
  });
  assert.equal(delivered.response.status, 201);
  assert.equal(delivered.data.status, 'received');
  const restocked = await request(`/parts/${gasket.data.id}`);
  assert.equal(restocked.data.onHand, 6);
  assert.equal(restocked.data.onOrder, 0);
  // Spreadsheet onboarding: preview an asset tree, apply the reviewed plan, import parts.
  const template = await fetch(url + '/api/v1/imports/assets/template', {
    headers: { Cookie: cookie },
  });
  assert.equal(template.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(
    Buffer.from(await template.arrayBuffer()).toString('utf8'),
    /^\uFEFF"name","equipment_type","location","status","parent"\r\n$/
  );
  const sheet =
    'name,equipment_type,parent\r\nSmoke press,Press,Smoke line\r\nSmoke line,Line,\r\n';
  const preview = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet },
  });
  assert.equal(preview.data.summary.create, 2);
  const imported = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet, dryRun: false, planHash: preview.data.planHash },
  });
  assert.equal(imported.data.applied, true);
  const registry = (await request('/assets?limit=100')).data.items;
  const line = registry.find((item) => item.name === 'Smoke line');
  assert.equal(
    registry.find((item) => item.name === 'Smoke press').parentId,
    line.id
  );
  // The reviewed plan was used up: applying it again is refused, not repeated.
  const replayedImport = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet, dryRun: false, planHash: preview.data.planHash },
  });
  assert.equal(replayedImport.error.code, 'PLAN_CHANGED');
  const stocked = await request('/imports/parts', {
    method: 'POST',
    body: {
      csv: 'sku,name,unit_cost,initial_quantity\r\nSMOKE-3,Smoke seal,2.5,6\r\n',
      dryRun: false,
    },
  });
  assert.equal(stocked.data.summary.create, 1);
  const seal = (await request('/parts?search=SMOKE-3')).data.items[0];
  assert.equal(seal.onHand, 6);
  assert.equal(seal.unitCost, 2.5);
  // Stock optimisation: parts registered just now have no whole period of history yet.
  const optimised = await request(
    '/inventory/optimisation?period=week&leadTimeDays=7&serviceLevel=0.99'
  );
  assert.equal(optimised.response.status, 200);
  assert.equal(optimised.data.parameters.periods, 52);
  assert.equal(optimised.data.parameters.serviceLevel, 0.99);
  const smokeBearing = optimised.data.items.find(
    (item) => item.sku === 'SMOKE-1'
  );
  assert.equal(smokeBearing.status, 'short-history');
  assert.equal(smokeBearing.demand.periods, 0);
  assert.equal(smokeBearing.recommended, null);
  assert.ok(optimised.data.summary.shortHistory >= 3);
  const apply = (version) =>
    request('/inventory/optimisation/apply', {
      method: 'POST',
      body: {
        parameters: optimised.data.parameters,
        parts: [{ partId: smokeBearing.partId, version }],
      },
    });
  assert.equal(
    (await apply(smokeBearing.version)).error.code,
    'NO_RECOMMENDATION'
  );
  assert.equal((await apply(1)).error.code, 'VERSION_CONFLICT');
  const outOfRange = await request('/inventory/optimisation?serviceLevel=0.5');
  assert.equal(outOfRange.response.status, 400);
  const privateHook = await request('/account/webhooks', {
    method: 'POST',
    body: {
      name: 'Metadata',
      url: 'https://169.254.169.254/latest',
      events: ['alert.opened'],
      password,
    },
  });
  assert.equal(privateHook.response.status, 400);
  const hook = await request('/account/webhooks', {
    method: 'POST',
    body: {
      name: 'Smoke receiver',
      url: 'https://factorymind-smoke.invalid/hook',
      events: ['work_order.completed'],
      password,
    },
  });
  assert.equal(hook.response.status, 201);
  assert.match(hook.data.secret, /^whsec_/);
  const step = await request(`/work-orders/${job.data.id}/checklist`, {
    method: 'POST',
    body: { description: 'Verify lockout' },
  });
  assert.equal(step.data.requiredOpen, 1);
  await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'in_progress', version: 1 },
  });
  const blocked = await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'completed', version: 2 },
  });
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.error.code, 'CHECKLIST_INCOMPLETE');
  await request(
    `/work-orders/${job.data.id}/checklist/${step.data.items[0].id}`,
    { method: 'PATCH', body: { done: true } }
  );
  const finished = await request(`/work-orders/${job.data.id}`, {
    method: 'PATCH',
    body: { status: 'completed', version: 2 },
  });
  assert.equal(finished.data.status, 'completed');
  const hookPath = `/account/webhooks/${hook.data.webhook.id}`;
  const queued = await request(hookPath + '/deliveries');
  assert.deepEqual(
    queued.data.items.map((item) => item.event),
    ['work_order.completed']
  );
  // The .invalid name never resolves, so attempts fail and are retried later.
  const ping = await request(hookPath + '/test', { method: 'POST' });
  assert.equal(ping.data.attempts, 1);
  assert.equal(ping.data.status, 'pending');
  assert.ok(ping.data.error);
  // A run-hour counter crossing its service point opens a work order at ingestion.
  const meter = await request('/meter-plans', {
    method: 'POST',
    body: {
      assetId: id,
      title: 'Service after 100 run hours',
      metric: 'run_hours',
      interval: 100,
      nextDue: 100,
    },
  });
  assert.equal(meter.response.status, 201);
  await request(`/assets/${id}/telemetry`, {
    method: 'POST',
    body: {
      samples: [
        { recordedAt: new Date().toISOString(), readings: { run_hours: 101 } },
      ],
    },
  });
  const serviced = (await request('/work-orders?limit=100')).data.items.filter(
    (order) => order.meterPlanId === meter.data.id
  );
  assert.equal(serviced.length, 1);
  assert.equal(serviced[0].meterDue, 100);
  const pareto = await request('/reliability/pareto');
  assert.equal(pareto.response.status, 200);
  // Two failures are too few for a Weibull fit, however close together they fall.
  const pump = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke pump', equipmentType: 'Smoke pump' },
  });
  for (let index = 0; index < 2; index += 1) {
    const failure = await request('/work-orders', {
      method: 'POST',
      body: {
        title: 'Smoke pump failure',
        assetId: pump.data.id,
        maintenanceType: 'corrective',
      },
    });
    for (const [status, version] of [
      ['in_progress', 1],
      ['completed', 2],
    ])
      await request(`/work-orders/${failure.data.id}`, {
        method: 'PATCH',
        body: { status, version },
      });
  }
  const life = await request(
    `/reliability/weibull?assetId=${pump.data.id}&preventiveCost=100&correctiveCost=1000`
  );
  assert.equal(life.response.status, 200);
  assert.equal(life.data.status, 'insufficient-data');
  assert.equal(life.data.data.failures + life.data.data.excluded, 2);
  assert.equal(life.data.headline, null);
  assert.equal(life.data.interval, null);
  // Reliability growth counts the same failures, and pools the whole workspace by default.
  const growth = await request(
    `/reliability/growth?assetId=${pump.data.id}&confidence=0.95&horizonDays=7`
  );
  assert.equal(growth.response.status, 200);
  assert.equal(growth.data.data.failures, life.data.data.failures);
  assert.equal(growth.data.data.excluded, life.data.data.excluded);
  assert.equal(growth.data.status, 'insufficient-data');
  assert.equal(growth.data.fit, null);
  const fleet = await request('/reliability/growth');
  assert.equal(fleet.response.status, 200);
  assert.equal(fleet.data.scope.equipmentType, null);
  assert.ok(fleet.data.scope.assets >= 2);
  assert.ok(fleet.data.data.failures >= growth.data.data.failures);
  const ambiguous = await request(
    `/reliability/growth?assetId=${pump.data.id}&equipmentType=Smoke%20pump`
  );
  assert.equal(ambiguous.response.status, 400);
  assert.equal(ambiguous.error.code, 'VALIDATION_ERROR');
  // The same two failures, reported moments ago, empty the pump's failure component.
  const pumpHealth = await request(`/assets/${pump.data.id}/health`);
  assert.equal(pumpHealth.response.status, 200);
  assert.equal(pumpHealth.data.components.length, 6);
  const failures = pumpHealth.data.components.find(
    (component) => component.key === 'failures'
  );
  assert.equal(failures.value, 0);
  assert.match(failures.driver, /^2 failures in the last 365 days/);
  assert.equal(pumpHealth.data.trend, null);
  const ranking = await request('/assets/health?limit=100');
  assert.ok(ranking.data.items.some((item) => item.asset.id === pump.data.id));
  const scores = ranking.data.items.map((item) => item.score);
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => a - b)
  );
  // The collector's token reads no alerts or work orders, so not through a score either.
  const unscoped = await request(`/assets/${id}/health`, { bearer });
  assert.equal(unscoped.response.status, 403);
  assert.equal(unscoped.error.code, 'INSUFFICIENT_SCOPE');
  const chain = await request('/audit/verify');
  assert.equal(chain.data.verified, true);
  assert.ok(chain.data.checked > 10);
  // A SIEM collector with an audit:read token follows the stream and reaches the head
  // the server verifies.
  const siem = await request('/auth/tokens', {
    method: 'POST',
    body: {
      name: 'Smoke SIEM',
      password,
      expiresInDays: 1,
      scopes: ['audit:read'],
    },
  });
  assert.equal(siem.response.status, 201);
  const collected = [];
  const collection = await collect({
    origin: url,
    token: siem.data.secret,
    state: initialState(),
    fetch,
    sleep: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
    write: (records) => collected.push(...records),
    save: () => {},
  });
  assert.equal(collection.problem, null);
  assert.equal(collected.length, collection.head);
  assert.equal(collected.at(-1).event, 'api_token.created');
  const verifiedHead = (await request('/audit/verify')).data.head;
  assert.deepEqual(
    { seq: collection.state.next, hash: collection.state.hash },
    verifiedHead
  );
  const cef = await fetch(url + '/api/v1/audit/stream?format=cef&limit=1', {
    headers: { Authorization: 'Bearer ' + siem.data.secret },
  });
  assert.equal(cef.status, 200);
  assert.equal(cef.headers.get('x-audit-next'), '1');
  assert.match(
    await cef.text(),
    /^CEF:0\|FactoryMind\|FactoryMind\|\d+\.\d+\.\d+\|account\.created\|account\.created\|5\|rt=\d+ .* cs4Label=hash cs4=[0-9a-f]{64}\n$/
  );
  const alerts = await request('/alerts?status=active');
  assert.equal(alerts.data.total, 1);
  assert.equal(alerts.data.items[0].lastValue, 50);
  assert.equal(alerts.data.items[0].occurrences, 1);
  const report = await request('/reports', {
    method: 'POST',
    body: {
      kind: 'planning',
      title: 'Smoke plan',
      summary: 'Disposable fixture',
      metrics: { goodUnits: 100 },
    },
  });
  assert.equal(report.response.status, 201);
  const order = await request('/work-orders', {
    method: 'POST',
    body: {
      title: 'Inspect motor',
      description: 'Disposable fixture',
      assetId: id,
    },
  });
  assert.equal(order.response.status, 201);
  assert.equal(
    (
      await request('/work-orders/' + order.data.id, {
        method: 'PATCH',
        body: { version: 1, status: 'in_progress' },
      })
    ).response.status,
    200
  );
  // Conditional requests through the production server, without the JSON helper:
  // a 304 has no body and a conditional DELETE has neither body nor Content-Type.
  const conditional = (resource, { method = 'GET', headers = {}, body } = {}) =>
    fetch(url + '/api/v1' + resource, {
      method,
      headers: {
        Cookie: cookie,
        Origin: url,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
  const reportPath = '/reports/' + report.data.id;
  const tagged = await conditional(reportPath);
  const etag = tagged.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{64}"$/);
  assert.equal(tagged.headers.get('cache-control'), 'private, no-cache');
  assert.match(tagged.headers.get('vary'), /Authorization, Cookie/);
  const revalidated = await conditional(reportPath, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(revalidated.status, 304);
  assert.equal(await revalidated.text(), '');
  assert.equal(revalidated.headers.get('etag'), etag);
  assert.equal(revalidated.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(revalidated.headers.get('x-frame-options'), 'DENY');
  assert.ok(revalidated.headers.get('x-request-id'));
  const reviewed = await conditional(reportPath, {
    method: 'PATCH',
    headers: { 'If-Match': 'W/"v1"' },
    body: { status: 'reviewed' },
  });
  assert.equal(reviewed.status, 200);
  assert.equal((await reviewed.json()).data.version, 2);
  const stale = await conditional(reportPath, {
    method: 'DELETE',
    headers: { 'If-Match': 'W/"v1"' },
  });
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).error.currentVersion, 2);
  assert.equal(stale.headers.get('etag'), null);
  assert.equal(stale.headers.get('cache-control'), 'no-store');
  assert.equal(
    (await conditional(reportPath, { headers: { 'If-None-Match': etag } }))
      .status,
    200
  );
  const disposable = await request('/reports', {
    method: 'POST',
    body: {
      kind: 'planning',
      title: 'Disposable plan',
      summary: 'Deleted by If-Match',
      metrics: { goodUnits: 1 },
    },
  });
  assert.equal(
    (
      await conditional('/reports/' + disposable.data.id, {
        method: 'DELETE',
        headers: { 'If-Match': 'W/"v1"' },
      })
    ).status,
    204
  );
  if (!external) {
    await stop();
    const backup = path.join(directory, 'backup.sqlite');
    await exec(
      process.execPath,
      ['.next/standalone/database-cli.mjs', 'backup', backup],
      { cwd: root, env, windowsHide: true }
    );
    const restored = path.join(directory, 'restored.sqlite');
    await copyFile(backup, restored);
    env.FACTORYMIND_DB_PATH = restored;
    const integrity = await exec(
      process.execPath,
      ['.next/standalone/database-cli.mjs', 'integrity'],
      { cwd: root, env, windowsHide: true }
    );
    assert.match(integrity.stdout, /ok/);
    await start();
    assert.equal((await request('/reports')).data.total, 1);
    assert.equal((await request('/alerts')).data.total, 1);
    assert.equal(
      (await request('/work-orders')).data.items[0].status,
      'in_progress'
    );
    assert.equal(
      (
        await request(`/assets/${id}/telemetry`, {
          method: 'POST',
          bearer,
          body: batch,
        })
      ).data.replayed,
      true
    );
  }
  assert.equal(
    (
      await request('/auth/tokens/' + issued.data.token.id, {
        method: 'DELETE',
      })
    ).response.status,
    200
  );
  assert.equal((await request('/assets', { bearer })).response.status, 401);
  // A technician invited into the owner's workspace can work orders but not assets.
  const ownerCookie = cookie;
  const invite = await request('/account/team/invitations', {
    method: 'POST',
    body: { role: 'technician' },
  });
  assert.equal(invite.response.status, 201);
  const memberEmail = `smoke-member-${randomUUID()}@example.test`;
  await request('/auth/register', {
    method: 'POST',
    body: {
      email: memberEmail,
      name: 'Team member fixture',
      password,
      registrationToken: invitation,
    },
  });
  await request('/auth/login', {
    method: 'POST',
    body: { email: memberEmail, password },
  });
  await request('/account/memberships/accept', {
    method: 'POST',
    body: { code: invite.data.code },
  });
  await request('/account/memberships/active', {
    method: 'POST',
    body: { workspaceId: signedIn.data.user.id },
  });
  assert.ok((await request('/assets')).data.total >= 1);
  const denied = await request('/assets', {
    method: 'POST',
    body: { name: 'Not allowed', equipmentType: 'Motor' },
  });
  assert.equal(denied.error.code, 'ROLE_FORBIDDEN');
  const memberOrder = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Member inspection' },
  });
  assert.equal(memberOrder.response.status, 201);
  const memberCookie = cookie;
  cookie = ownerCookie;
  const attributed = await request('/audit?limit=5');
  assert.ok(
    attributed.data.items.some(
      (item) =>
        item.event === 'work_order.created' &&
        item.actorName === 'Team member fixture'
    )
  );
  // The owner sees what to fix in the shared workspace; a technician may not look.
  const posture = await request('/account/security-posture');
  assert.equal(posture.response.status, 200);
  assert.ok(posture.data.score >= 0 && posture.data.score <= 100);
  const raised = posture.data.findings.map((finding) => finding.id);
  assert.ok(raised.includes('owner-mfa-off'));
  assert.ok(raised.includes('team-mfa-optional'));
  assert.ok(!JSON.stringify(posture.data).includes('whsec_'));
  cookie = memberCookie;
  assert.equal(
    (await request('/account/security-posture')).error.code,
    'ROLE_FORBIDDEN'
  );
  cookie = ownerCookie;
  // A viewer reports a problem; once a planner, the same member accepts it into work.
  const memberId = (await request('/account/team')).data.members[0].userId;
  const setRole = (role) =>
    request(`/account/team/members/${memberId}`, {
      method: 'PATCH',
      body: { role },
    });
  assert.equal((await setRole('viewer')).response.status, 200);
  cookie = memberCookie;
  const reported = await request('/work-requests', {
    method: 'POST',
    body: { assetId: id, title: 'Smoke motor overheating', urgency: 'urgent' },
  });
  assert.equal(reported.response.status, 201);
  assert.equal(reported.data.requestedByName, 'Team member fixture');
  const repeated = await request('/work-requests', {
    method: 'POST',
    body: { assetId: id, title: 'smoke motor overheating!' },
  });
  assert.equal(repeated.error.code, 'DUPLICATE_REQUEST');
  assert.equal(repeated.error.existingId, reported.data.id);
  const accept = () =>
    request(`/work-requests/${reported.data.id}/accept`, {
      method: 'POST',
      body: { version: reported.data.version },
    });
  assert.equal((await accept()).error.code, 'ROLE_FORBIDDEN');
  cookie = ownerCookie;
  assert.equal((await setRole('planner')).response.status, 200);
  cookie = memberCookie;
  const accepted = await accept();
  assert.equal(accepted.response.status, 201);
  assert.equal(accepted.data.workRequest.status, 'accepted');
  const linked = await request(`/work-orders/${accepted.data.workOrder.id}`);
  assert.equal(linked.data.workRequestId, reported.data.id);
  assert.equal(linked.data.priority, 'high');
  // The planner adds a craft and themselves as a technician, assigns the accepted
  // order and finds it in their own queue; the owner, who is no technician, has none.
  assert.equal(
    (await request('/crafts', { method: 'POST', body: { name: 'Electrical' } }))
      .response.status,
    201
  );
  const crew = await request('/technicians', {
    method: 'POST',
    body: { memberId, crafts: ['electrical'], weeklyHours: 32 },
  });
  assert.equal(crew.response.status, 201);
  assert.equal(crew.data.name, 'Team member fixture');
  const unknownCraft = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Weld bracket', craft: 'Welding', assigneeId: crew.data.id },
  });
  assert.equal(unknownCraft.error.code, 'UNKNOWN_CRAFT');
  const assigned = await request(`/work-orders/${linked.data.id}`, {
    method: 'PATCH',
    body: {
      assigneeId: crew.data.id,
      craft: 'Electrical',
      estimatedHours: 1.5,
      version: linked.data.version,
    },
  });
  assert.equal(assigned.response.status, 200);
  assert.equal(assigned.data.assigneeName, 'Team member fixture');
  const queue = await request('/my-work');
  assert.equal(queue.data.technician.id, crew.data.id);
  assert.deepEqual(
    queue.data.items.map((item) => item.id),
    [linked.data.id]
  );
  assert.equal(queue.data.technician.openEstimatedHours, 1.5);
  // A schedule's craft and estimate reach the order it opens, and levelling fits that
  // planned work and the assigned order into the member's 32 hours this week.
  const panelCheck = await request('/maintenance-schedules', {
    method: 'POST',
    body: {
      title: 'Smoke panel check',
      intervalDays: 30,
      firstDueAt: new Date().toISOString(),
      craft: 'Electrical',
      estimatedHours: 2,
    },
  });
  assert.equal(panelCheck.data.craft, 'Electrical');
  const generated = (
    await request('/maintenance-schedules/run', { method: 'POST' })
  ).data.generated.find((item) => item.scheduleId === panelCheck.data.id);
  assert.equal(
    (await request(`/work-orders/${generated.workOrderId}`)).data
      .estimatedHours,
    2
  );
  const before = await request('/planning/capacity?weeks=2');
  const electrical = (report) =>
    report.crafts.find((row) => row.craft === 'Electrical');
  assert.equal(electrical(before.data).load[0].availableHours, 32);
  assert.ok(before.data.backlog.estimatedHours >= 3.5);
  const level = (body) =>
    request('/planning/schedule/level', { method: 'POST', body });
  const proposal = await level({ weeks: 2 });
  assert.equal(proposal.data.applied, false);
  assert.deepEqual(
    proposal.data.changes
      .map((change) => change.workOrderId)
      .filter((workOrderId) =>
        [linked.data.id, generated.workOrderId].includes(workOrderId)
      )
      .sort(),
    [linked.data.id, generated.workOrderId].sort()
  );
  const applied = await level({
    weeks: 2,
    apply: true,
    planId: proposal.data.planId,
  });
  assert.equal(applied.data.applied, true);
  assert.equal(
    (await request(`/work-orders/${linked.data.id}`)).data.scheduledWeek,
    applied.data.weeks[0]
  );
  assert.equal(
    electrical((await request('/planning/capacity?weeks=2')).data).load[0]
      .plannedHours,
    3.5
  );
  // Once applied, the same proposal no longer matches the schedule.
  assert.equal(
    (await level({ weeks: 2, apply: true, planId: proposal.data.planId })).error
      .code,
    'VERSION_CONFLICT'
  );
  // The planner sets critical targets; a critical repair runs a 15-minute response clock,
  // starting it meets the target and the compliance report counts it.
  const setCritical = (body) =>
    request('/sla/targets/critical', { method: 'PATCH', body });
  assert.equal(
    (await setCritical({ responseHours: 0.25, resolutionHours: 4, version: 0 }))
      .data.version,
    1
  );
  assert.equal(
    (await setCritical({ responseHours: 1, version: 0 })).error.code,
    'VERSION_CONFLICT'
  );
  const breakdown = await request('/work-orders', {
    method: 'POST',
    body: {
      title: 'Smoke SLA breakdown',
      priority: 'critical',
      maintenanceType: 'corrective',
    },
  });
  assert.equal(breakdown.data.sla.response.state, 'on_track');
  assert.equal(
    Date.parse(breakdown.data.sla.response.dueAt) -
      Date.parse(breakdown.data.createdAt),
    900000
  );
  const responded = await request(`/work-orders/${breakdown.data.id}`, {
    method: 'PATCH',
    body: { status: 'in_progress', version: breakdown.data.version },
  });
  assert.equal(responded.data.sla.response.state, 'met');
  assert.equal(responded.data.sla.resolution.state, 'on_track');
  const compliance = (await request('/reports/sla')).data.byPriority[0];
  assert.equal(compliance.priority, 'critical');
  assert.equal(compliance.response.met, 1);
  assert.equal(compliance.response.compliancePercent, 100);
  assert.equal(compliance.resolution.running, 1);
  // The scorecard times the same response by its first start against the target.
  const responseTime = kpi(
    (await request('/reports/scorecard')).data,
    'responseTime'
  );
  assert.equal(responseTime.status, 'on-target');
  assert.equal(
    responseTime.facts.find((fact) => fact.key === 'withinTargetPercent')
      .current,
    100
  );
  // Lockout/tagout: work on a press with an isolation procedure starts only under a
  // permit with every point applied and verified, and completes once it is closed.
  const smokePress = await request('/assets', {
    method: 'POST',
    body: { name: 'Smoke press', equipmentType: 'Press' },
  });
  const procedure = await request(
    `/assets/${smokePress.data.id}/isolation-procedure`,
    {
      method: 'PATCH',
      body: {
        points: [
          {
            energyType: 'electrical',
            location: 'Smoke panel, breaker 4',
            method: 'Open the breaker, fit a lock and tag',
            verification: 'Press start; nothing moves',
          },
        ],
        version: 0,
      },
    }
  );
  assert.equal(procedure.data.version, 1);
  const dieChange = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke die change', assetId: smokePress.data.id },
  });
  assert.equal(dieChange.data.isolation.required, true);
  const startDie = () =>
    request(`/work-orders/${dieChange.data.id}`, {
      method: 'PATCH',
      body: { status: 'in_progress', version: dieChange.data.version },
    });
  assert.equal((await startDie()).error.code, 'PERMIT_REQUIRED');
  let permit = (
    await request('/permits', {
      method: 'POST',
      body: { workOrderId: dieChange.data.id },
    })
  ).data;
  assert.equal(permit.number, 'PTW-000001');
  for (const step of ['applied', 'verified'])
    permit = (
      await request(`/permits/${permit.id}/steps`, {
        method: 'POST',
        body: {
          position: 1,
          step,
          by: 'Smoke fitter',
          version: permit.version,
        },
      })
    ).data;
  assert.equal(permit.isolated, true);
  const runningDie = await startDie();
  assert.equal(runningDie.data.status, 'in_progress');
  const completeDie = () =>
    request(`/work-orders/${dieChange.data.id}`, {
      method: 'PATCH',
      body: { status: 'completed', version: runningDie.data.version },
    });
  assert.equal((await completeDie()).error.code, 'PERMIT_OPEN');
  permit = (
    await request(`/permits/${permit.id}/steps`, {
      method: 'POST',
      body: {
        position: 1,
        step: 'removed',
        by: 'Smoke fitter',
        version: permit.version,
      },
    })
  ).data;
  const closedPermit = await request(`/permits/${permit.id}/close`, {
    method: 'POST',
    body: { version: permit.version },
  });
  assert.equal(closedPermit.data.status, 'closed');
  assert.equal((await completeDie()).data.status, 'completed');
  const printable = await fetch(`${url}/permits/${permit.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(printable.status, 200);
  assert.match(printable.headers.get('content-type'), /text\/html/);
  assert.equal(printable.headers.get('x-frame-options'), 'DENY');
  // Asset criticality: the member planner assesses the press as class A, and new work
  // on it without a priority opens at high.
  const assessedPress = await request(
    `/assets/${smokePress.data.id}/criticality`,
    {
      method: 'PATCH',
      body: {
        safety: 5,
        environment: 2,
        production: 4,
        cost: 3,
        likelihood: 3,
        note: 'Crush hazard at the die',
        version: 0,
      },
    }
  );
  assert.equal(assessedPress.data.riskScore, 15);
  assert.equal(assessedPress.data.riskClass, 'A');
  const guardCheck = await request('/work-orders', {
    method: 'POST',
    body: { title: 'Smoke guard check', assetId: smokePress.data.id },
  });
  assert.equal(guardCheck.data.priority, 'high');
  assert.equal(guardCheck.data.assetRiskClass, 'A');
  const classA = await request('/assets?riskClass=A');
  assert.deepEqual(
    classA.data.items.map((item) => item.id),
    [smokePress.data.id]
  );
  const riskMatrix = (await request('/reports/criticality')).data;
  assert.equal(
    riskMatrix.matrix.find(
      (cell) => cell.likelihood === 3 && cell.consequence === 5
    ).assets,
    1
  );
  assert.equal(riskMatrix.classes[0].items[0].assetId, smokePress.data.id);
  // The planner's stream withholds the owner's sign-ins and tokens and has no hashes.
  const memberStream = await request('/audit/stream?limit=1000');
  assert.equal(memberStream.response.status, 200);
  assert.ok(memberStream.data.items.some((item) => item.gap === 'withheld'));
  assert.ok(
    memberStream.data.items.every(
      (item) => item.hash === null && !/^(session|api_token)\./.test(item.event)
    )
  );
  cookie = ownerCookie;
  assert.equal((await request('/my-work')).data.technician, null);
  const recent = (await request('/audit?limit=80')).data.items;
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'work_order.assigned' &&
        item.resourceId === linked.data.id &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'work_schedule.levelled' &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'sla_target.updated' &&
        item.metadata.priority === 'critical' &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'permit.issued' &&
        item.resourceId === permit.id &&
        item.actorName === 'Team member fixture'
    )
  );
  assert.ok(
    recent.some(
      (item) =>
        item.event === 'asset_criticality.assessed' &&
        item.resourceId === smokePress.data.id &&
        item.metadata.riskClass === 'A' &&
        item.actorName === 'Team member fixture'
    )
  );
  // Two-factor sign-in on a second account, without disturbing the first session.
  const firstCookie = cookie;
  const guarded = `smoke-mfa-${randomUUID()}@example.test`;
  await request('/auth/register', {
    method: 'POST',
    body: {
      email: guarded,
      name: 'Two-factor fixture',
      password,
      registrationToken: invitation,
    },
  });
  await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password },
  });
  const enrol = await request('/auth/mfa/setup', {
    method: 'POST',
    body: { password },
  });
  const enabled = await request('/auth/mfa/enable', {
    method: 'POST',
    body: { code: totp(enrol.data.secret, Date.now()) },
  });
  assert.equal(enabled.data.recoveryCodes.length, 10);
  await request('/auth/logout', { method: 'POST' });
  const challenged = await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password },
  });
  assert.equal(challenged.error.code, 'MFA_REQUIRED');
  const recovered = await request('/auth/login', {
    method: 'POST',
    body: { email: guarded, password, code: enabled.data.recoveryCodes[0] },
  });
  assert.equal(recovered.response.status, 200);
  assert.equal((await request('/auth/sessions')).data.items.length, 1);
  cookie = firstCookie;
  if (directory) {
    // Seeds and signing secrets reach the database only in encrypted form.
    const { DatabaseSync } = await import('node:sqlite');
    const stored = new DatabaseSync(env.FACTORYMIND_DB_PATH, {
      readOnly: true,
    });
    const values = [
      ...stored
        .prepare(
          'SELECT totp_secret AS value FROM users WHERE totp_secret IS NOT NULL'
        )
        .all(),
      ...stored.prepare('SELECT secret AS value FROM webhooks').all(),
    ].map((row) => String(row.value));
    stored.close();
    assert.ok(values.length >= 2);
    assert.ok(values.every((value) => value.startsWith('enc:v1:')));
  }
  console.log(
    'Production smoke passed: security headers, login, Origin checks, scoped tokens, replay protection, summaries, alerts, anomaly screening, OEE, energy performance, inventory, purchase orders and receiving, spreadsheet imports, stock optimisation, maintenance cost, maintenance scorecard, checklists, asset hierarchy, usage-based maintenance, failure Pareto, Weibull life analysis, reliability growth, asset health index, audit chain, audit stream and collector, webhooks, team roles and attribution, security posture, work requests and triage, crafts, technicians and work assignment, capacity planning and schedule levelling, service-level targets and compliance, lockout/tagout permits to work, asset criticality and the risk matrix, conditional requests, two-factor sign-in, encrypted secrets, session list, account export, metrics access, reports, work orders' +
      (external ? '.' : ', backup, integrity and restored persistence.')
  );
} finally {
  await stop();
  if (directory) {
    const target = path.resolve(directory);
    const parent = path.resolve(tmpdir());
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith('factorymind-smoke-'));
    assert.equal((await lstat(target)).isSymbolicLink(), false);
    await rm(target, { recursive: true });
  }
}
