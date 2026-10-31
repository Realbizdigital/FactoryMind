// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from './route';
afterEach(() => vi.unstubAllEnvs());
it('stays hidden without a configured token and serves the app version with one', async () => {
  vi.stubEnv('FACTORYMIND_METRICS_TOKEN', '');
  expect(GET(new Request('http://localhost/api/metrics')).status).toBe(404);
  const token = 'route-test-metrics-token-0123456789abcdef';
  vi.stubEnv('FACTORYMIND_METRICS_TOKEN', token);
  const response = GET(
    new Request('http://localhost/api/metrics', {
      headers: { authorization: 'Bearer ' + token },
    })
  );
  expect(response.status).toBe(200);
  expect(await response.text()).toMatch(
    /factorymind_build_info\{version="\d+\.\d+\.\d+"\} 1/
  );
});
