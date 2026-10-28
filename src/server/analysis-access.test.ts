// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('./database', async () => ({
  ...(await vi.importActual('./database')),
  getDatabase: vi.fn(),
}));
import { cookies } from 'next/headers';
import { getDatabase } from './database';
import { backendFixture } from '@/test/backend-fixtures';
import { authorizeAnalysis } from './analysis-access';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.stubEnv('APP_ORIGIN', fixture.config.origin);
  vi.stubEnv('FACTORYMIND_REGISTRATION_TOKEN', '');
  vi.stubEnv('AI_DAILY_LIMIT', '100');
  vi.stubEnv('GOOGLE_GENAI_API_KEY', '');
  vi.stubEnv('GOOGLE_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.mocked(getDatabase).mockReturnValue(fixture.db);
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined } as never);
});
afterEach(() => {
  fixture.db.close();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it('denies missing or expired sessions before provider access', async () => {
  await expect(authorizeAnalysis()).rejects.toThrow('Sign in');
  vi.mocked(cookies).mockResolvedValue({
    get: () => ({ value: 'x'.repeat(43) }),
  } as never);
  await expect(authorizeAnalysis()).rejects.toThrow('session expired');
});
it('rejects an unconfigured provider without reserving quota', async () => {
  fixture.db
    .prepare('UPDATE sessions SET expires_ms = ?')
    .run(Date.now() + 600000);
  vi.mocked(cookies).mockResolvedValue({
    get: () => ({ value: fixture.alice.token }),
  } as never);
  await expect(authorizeAnalysis()).rejects.toThrow('not configured');
  expect(
    fixture.db
      .prepare("SELECT * FROM rate_counters WHERE scope = 'ai-day'")
      .all()
  ).toHaveLength(0);
});
it('requires a valid session and reserves shared quota before returning a user', async () => {
  fixture.db
    .prepare('UPDATE sessions SET expires_ms = ?')
    .run(Date.now() + 600000);
  vi.mocked(cookies).mockResolvedValue({
    get: () => ({ value: fixture.alice.token }),
  } as never);
  vi.stubEnv('GOOGLE_GENAI_API_KEY', 'test-only-key');
  for (let index = 0; index < 6; index++)
    expect((await authorizeAnalysis()).id).toBe(fixture.alice.id);
  await expect(authorizeAnalysis()).rejects.toThrow('budget exhausted');
});
