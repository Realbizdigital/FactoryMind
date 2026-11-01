import { equalSecret } from './security';
import { secretValue } from './secrets';

/** Request duration histogram bucket bounds in seconds. */
export const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

type Histogram = { buckets: number[]; sum: number; count: number };
export type MetricsRegistry = {
  started: number;
  requests: Map<string, number>;
  durations: Map<string, Histogram>;
};

export function createRegistry(started = Date.now()): MetricsRegistry {
  return { started, requests: new Map(), durations: new Map() };
}
const state = globalThis as typeof globalThis & {
  __factoryMindMetrics?: MetricsRegistry;
};
/** Process-wide registry; survives module reloads in development. */
export const registry = (state.__factoryMindMetrics ??= createRegistry());

const escape = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (values: Record<string, string>) =>
  '{' +
  Object.entries(values)
    .map(([key, value]) => `${key}="${escape(value)}"`)
    .join(',') +
  '}';

/**
 * Record one API response. Labels must be bounded: callers pass the logged method
 * (a fixed set), a route template rather than a raw path, and the status code.
 */
export function recordRequest(
  target: MetricsRegistry,
  method: string,
  route: string,
  status: number,
  durationMs: number
) {
  const requestKey = labels({ method, route, status: String(status) });
  target.requests.set(requestKey, (target.requests.get(requestKey) ?? 0) + 1);
  const durationKey = labels({ method, route });
  const histogram = target.durations.get(durationKey) ?? {
    buckets: DURATION_BUCKETS.map(() => 0),
    sum: 0,
    count: 0,
  };
  const seconds = Math.max(0, durationMs) / 1000;
  DURATION_BUCKETS.forEach((bound, index) => {
    if (seconds <= bound) histogram.buckets[index] += 1;
  });
  histogram.sum += seconds;
  histogram.count += 1;
  target.durations.set(durationKey, histogram);
}

/** Render the Prometheus text exposition format, version 0.0.4. */
export function renderMetrics(
  target: MetricsRegistry,
  version: string,
  now = Date.now(),
  memory: NodeJS.MemoryUsage = process.memoryUsage()
) {
  const lines = [
    '# HELP factorymind_build_info Application version.',
    '# TYPE factorymind_build_info gauge',
    `factorymind_build_info${labels({ version })} 1`,
    '# HELP factorymind_uptime_seconds Seconds since this process started recording.',
    '# TYPE factorymind_uptime_seconds gauge',
    `factorymind_uptime_seconds ${Math.max(0, (now - target.started) / 1000)}`,
    '# HELP process_resident_memory_bytes Resident set size.',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${memory.rss}`,
    '# HELP nodejs_heap_used_bytes V8 heap in use.',
    '# TYPE nodejs_heap_used_bytes gauge',
    `nodejs_heap_used_bytes ${memory.heapUsed}`,
    '# HELP factorymind_http_requests_total API responses by method, route template and status.',
    '# TYPE factorymind_http_requests_total counter',
  ];
  for (const [key, value] of [...target.requests].sort(([a], [b]) =>
    a.localeCompare(b)
  ))
    lines.push(`factorymind_http_requests_total${key} ${value}`);
  lines.push(
    '# HELP factorymind_http_request_duration_seconds API response time by method and route template.',
    '# TYPE factorymind_http_request_duration_seconds histogram'
  );
  for (const [key, histogram] of [...target.durations].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const base = key.slice(1, -1);
    DURATION_BUCKETS.forEach((bound, index) =>
      lines.push(
        `factorymind_http_request_duration_seconds_bucket{${base},le="${bound}"} ${histogram.buckets[index]}`
      )
    );
    lines.push(
      `factorymind_http_request_duration_seconds_bucket{${base},le="+Inf"} ${histogram.count}`,
      `factorymind_http_request_duration_seconds_sum${key} ${histogram.sum}`,
      `factorymind_http_request_duration_seconds_count${key} ${histogram.count}`
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * Serve metrics only when FACTORYMIND_METRICS_TOKEN (or its _FILE variant) is configured
 * and the scraper presents it as a Bearer token. Unconfigured endpoints answer 404 so
 * their existence is not advertised.
 */
export function metricsResponse(
  request: Request,
  target: MetricsRegistry,
  version: string,
  environment: Record<string, string | undefined> = process.env
) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  let secret: string;
  try {
    secret = secretValue('FACTORYMIND_METRICS_TOKEN', environment);
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers });
  }
  if (!secret) return new Response(null, { status: 404, headers });
  if (secret.length < 32)
    return Response.json({ status: 'unavailable' }, { status: 503, headers });
  const match = /^Bearer (\S{1,256})$/.exec(
    request.headers.get('authorization') || ''
  );
  if (!match || !equalSecret(match[1], secret))
    return new Response(null, {
      status: 401,
      headers: { ...headers, 'WWW-Authenticate': 'Bearer realm="metrics"' },
    });
  return new Response(renderMetrics(target, version), {
    headers: {
      ...headers,
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
    },
  });
}
