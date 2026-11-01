// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { openDatabase } from './database';
import { createApi } from './api';
import { createServiceLogger } from './logger';
import {
  createRegistry,
  DURATION_BUCKETS,
  metricsResponse,
  recordRequest,
  renderMetrics,
} from './metrics';

afterEach(() => vi.restoreAllMocks());
const memory = { rss: 1000, heapUsed: 500 } as NodeJS.MemoryUsage;
const secret = 'metrics-scrape-token-with-at-least-32-chars';
const scrape = (authorization?: string) =>
  new Request('http://localhost/api/metrics', {
    headers: authorization ? { authorization } : {},
  });

it('counts responses and fills cumulative duration buckets', () => {
  const registry = createRegistry(0);
  recordRequest(registry, 'GET', '/api/v1/assets', 200, 4);
  recordRequest(registry, 'GET', '/api/v1/assets', 200, 300);
  recordRequest(registry, 'GET', '/api/v1/assets', 404, -5);
  recordRequest(registry, 'POST', '/api/v1/assets', 201, 20000);
  const text = renderMetrics(registry, '1.2.3', 90000, memory);
  expect(text).toContain('factorymind_build_info{version="1.2.3"} 1');
  expect(text).toContain('factorymind_uptime_seconds 90');
  expect(text).toContain('process_resident_memory_bytes 1000');
  expect(text).toContain('nodejs_heap_used_bytes 500');
  expect(text).toContain(
    'factorymind_http_requests_total{method="GET",route="/api/v1/assets",status="200"} 2'
  );
  expect(text).toContain(
    'factorymind_http_requests_total{method="GET",route="/api/v1/assets",status="404"} 1'
  );
  const bucket = (method: string, le: number | string) =>
    Number(
      new RegExp(
        `factorymind_http_request_duration_seconds_bucket\\{method="${method}",route="/api/v1/assets",le="${String(le).replace(/[.+]/g, (c) => '\\' + c)}"\\} (\\d+)`
      ).exec(text)![1]
    );
  expect(bucket('GET', 0.005)).toBe(2);
  expect(bucket('GET', 0.25)).toBe(2);
  expect(bucket('GET', 0.5)).toBe(3);
  expect(bucket('GET', '+Inf')).toBe(3);
  expect(bucket('POST', 10)).toBe(0);
  expect(bucket('POST', '+Inf')).toBe(1);
  expect(text).toContain(
    'factorymind_http_request_duration_seconds_sum{method="GET",route="/api/v1/assets"} 0.304'
  );
  expect(text).toContain(
    'factorymind_http_request_duration_seconds_count{method="POST",route="/api/v1/assets"} 1'
  );
  expect(text.endsWith('\n')).toBe(true);
  expect(DURATION_BUCKETS).toEqual([...DURATION_BUCKETS].sort((a, b) => a - b));
});

it('escapes label values', () => {
  const registry = createRegistry(0);
  recordRequest(registry, 'GET', 'a"b\\c\nd', 200, 1);
  expect(renderMetrics(registry, 'x', 0, memory)).toContain(
    'route="a\\"b\\\\c\\nd"'
  );
});

it('hides the endpoint until configured and requires the scrape token', async () => {
  const registry = createRegistry(0);
  recordRequest(registry, 'GET', '/api/v1/summary', 200, 1);
  expect(metricsResponse(scrape(), registry, '1', {}).status).toBe(404);
  expect(
    metricsResponse(scrape(), registry, '1', {
      FACTORYMIND_METRICS_TOKEN: 'too-short',
    }).status
  ).toBe(503);
  expect(
    metricsResponse(scrape(), registry, '1', {
      FACTORYMIND_METRICS_TOKEN: secret,
      FACTORYMIND_METRICS_TOKEN_FILE: '/run/secrets/metrics',
    }).status
  ).toBe(503);
  const environment = { FACTORYMIND_METRICS_TOKEN: secret };
  for (const header of [undefined, 'Bearer wrong', 'Basic ' + secret, secret]) {
    const denied = metricsResponse(scrape(header), registry, '1', environment);
    expect(denied.status, String(header)).toBe(401);
    expect(denied.headers.get('WWW-Authenticate')).toContain('Bearer');
  }
  const allowed = metricsResponse(
    scrape('Bearer ' + secret),
    registry,
    '1.0.0',
    environment
  );
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get('Content-Type')).toContain('version=0.0.4');
  expect(allowed.headers.get('Cache-Control')).toBe('no-store');
  const text = await allowed.text();
  expect(text).toContain('route="/api/v1/summary"');
  expect(text).not.toContain(secret);
});

it('records API traffic by route template without raw identifiers', async () => {
  const db = openDatabase(':memory:');
  const registry = createRegistry(0);
  const api = createApi(
    db,
    {
      origin: 'http://localhost:9002',
      secureCookies: false,
      registrationToken: '',
      sessionHours: 8,
    },
    Date.now,
    createServiceLogger({ write() {} }),
    registry
  );
  await api(new Request('http://localhost:9002/api/v1/auth/me'));
  await api(
    new Request(
      'http://localhost:9002/api/v1/assets/11111111-1111-4111-8111-111111111111'
    )
  );
  await api(new Request('http://localhost:9002/api/v1/private-value'));
  const text = renderMetrics(registry, '1', 0, memory);
  expect(text).toContain(
    'factorymind_http_requests_total{method="GET",route="/api/v1/auth/me",status="200"} 1'
  );
  expect(text).toContain(
    'factorymind_http_requests_total{method="GET",route="/api/v1/assets/:id",status="401"} 1'
  );
  expect(text).toContain('route="/api/v1/:unmatched"');
  expect(text).not.toContain('11111111');
  expect(text).not.toContain('private-value');
  db.close();
});
