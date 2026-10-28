import { afterEach, expect, it, vi } from 'vitest';
import { apiRequest, BackendRequestError } from './api-client';
afterEach(() => vi.unstubAllGlobals());
it('sends same-origin cookies, disables caches and encodes JSON headers only for writes', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ data: { id: 'one' } }));
  vi.stubGlobal('fetch', fetcher);
  expect(await apiRequest('/assets', { method: 'POST', body: '{}' })).toEqual({
    id: 'one',
  });
  expect(fetcher).toHaveBeenCalledWith(
    '/api/v1/assets',
    expect.objectContaining({
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
    })
  );
  fetcher.mockResolvedValue(new Response(null, { status: 204 }));
  expect(
    await apiRequest('/reports/one', { method: 'DELETE' })
  ).toBeUndefined();
});
it('propagates safe server failures with their request ID', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json(
        {
          error: { message: 'Reload before editing.' },
          requestId: 'request-one',
        },
        { status: 409 }
      )
    )
  );
  await expect(apiRequest('/assets')).rejects.toMatchObject({
    status: 409,
    requestId: 'request-one',
    message: 'Reload before editing.',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({}, { status: 503 }))
  );
  await expect(apiRequest('/assets')).rejects.toBeInstanceOf(
    BackendRequestError
  );
});
