import { afterEach, beforeEach, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';

export let fixture: Awaited<ReturnType<typeof backendFixture>>;
/** A fresh backend per test, with request logs silenced. */
export function setupExportFixture() {
  beforeEach(async () => {
    fixture = await backendFixture();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    fixture.db.close();
    vi.restoreAllMocks();
  });
}
export const post = async (path: string, body: unknown, cookie?: string) =>
  (await (await fixture.request(path, { method: 'POST', body, cookie })).json())
    .data;
