// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { backendFixture, reportDraft } from '@/test/backend-fixtures';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function create(extra = {}) {
  const response = await fixture.request('/reports', {
    method: 'POST',
    body: { ...reportDraft, ...extra },
  });
  expect(response.status).toBe(201);
  return (await response.json()).data;
}
it('persists a validated report and never trusts user ownership fields', async () => {
  const result = await create();
  expect(result.version).toBe(1);
  expect((await fixture.request('/reports/' + result.id)).status).toBe(200);
  expect(
    (
      await fixture.request('/reports', {
        method: 'POST',
        body: { ...reportDraft, userId: fixture.bob.id },
      })
    ).status
  ).toBe(400);
});
it('isolates list, read, update, delete and CSV export by account', async () => {
  const result = await create();
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    const response = await fixture.request('/reports/' + result.id, {
      method,
      cookie: fixture.bob.cookie,
      ...(method === 'GET'
        ? {}
        : {
            body:
              method === 'PATCH'
                ? { status: 'reviewed', version: 1 }
                : { version: 1 },
          }),
    });
    expect(response.status).toBe(404);
  }
  expect(
    (
      await (
        await fixture.request('/reports', { cookie: fixture.bob.cookie })
      ).json()
    ).data.total
  ).toBe(0);
  expect(
    await (
      await fixture.request('/reports/export', { cookie: fixture.bob.cookie })
    ).text()
  ).not.toContain(reportDraft.title);
});
it('rejects stale updates and stale deletes without losing newer data', async () => {
  const result = await create();
  const patch = await fixture.request('/reports/' + result.id, {
    method: 'PATCH',
    body: { title: 'Reviewed title', status: 'reviewed', version: 1 },
  });
  expect((await patch.json()).data.version).toBe(2);
  expect(
    (
      await fixture.request('/reports/' + result.id, {
        method: 'PATCH',
        body: { title: 'Stale', version: 1 },
      })
    ).status
  ).toBe(409);
  expect(
    (
      await fixture.request('/reports/' + result.id, {
        method: 'DELETE',
        body: { version: 1 },
      })
    ).status
  ).toBe(409);
  const current = (
    await (await fixture.request('/reports/' + result.id)).json()
  ).data;
  expect(current.title).toBe('Reviewed title');
  expect(
    (
      await fixture.request('/reports/' + result.id, {
        method: 'DELETE',
        body: { version: 2 },
      })
    ).status
  ).toBe(204);
  expect((await fixture.request('/reports/' + result.id)).status).toBe(404);
});
it('supports replay-safe creation and rejects client-ID reuse with changed content', async () => {
  const clientId = randomUUID();
  const result = await create({ clientId });
  const replay = await fixture.request('/reports', {
    method: 'POST',
    body: { ...reportDraft, clientId },
  });
  expect(replay.status).toBe(200);
  expect((await replay.json()).data.id).toBe(result.id);
  expect(
    (
      await fixture.request('/reports', {
        method: 'POST',
        body: { ...reportDraft, clientId, title: 'Changed' },
      })
    ).status
  ).toBe(409);
});
it('imports browser summaries atomically and skips exact duplicate IDs', async () => {
  const record = {
    ...reportDraft,
    id: randomUUID(),
    createdAt: new Date(fixture.now()).toISOString(),
    status: 'reviewed',
  };
  const first = await fixture.request('/reports/import', {
    method: 'POST',
    body: { records: [record] },
  });
  expect((await first.json()).data).toEqual({ imported: 1, skipped: 0 });
  expect(
    (
      await (
        await fixture.request('/reports/import', {
          method: 'POST',
          body: { records: [record] },
        })
      ).json()
    ).data
  ).toEqual({ imported: 0, skipped: 1 });
  const changed = { ...record, title: 'Conflict' };
  const response = await fixture.request('/reports/import', {
    method: 'POST',
    body: {
      records: [
        { ...record, id: randomUUID(), title: 'Must roll back' },
        changed,
      ],
    },
  });
  expect(response.status).toBe(409);
  expect((await (await fixture.request('/reports')).json()).data.total).toBe(1);
});
it('filters by inclusive UTC dates, type, review state and literal search', async () => {
  await create();
  fixture.advance(1000);
  await create({
    title: 'Workstation B',
    kind: 'ergonomics',
    metrics: { ergonomics: 75 },
  });
  const response = await fixture.request(
    '/reports?kind=ergonomics&search=workstation&since=2026-10-28&until=2026-10-28&status=new'
  );
  expect((await response.json()).data.items).toHaveLength(1);
  expect((await fixture.request('/reports?since=2026-02-30')).status).toBe(400);
  expect(
    (await fixture.request('/reports?since=2026-10-30&until=2026-10-29')).status
  ).toBe(400);
});
it('paginates deterministically and exports all matching rows with formula protection', async () => {
  await create({ title: '=FORMULA()' });
  await create({ title: 'Second' });
  const page = (await (await fixture.request('/reports?limit=1')).json()).data;
  expect(page.total).toBe(2);
  expect(page.nextOffset).toBe(1);
  const second = (
    await (await fixture.request('/reports?limit=1&offset=1')).json()
  ).data;
  expect(second.items[0].id).not.toBe(page.items[0].id);
  const response = await fixture.request('/reports/export?limit=1');
  expect(response.headers.get('Content-Type')).toContain('text/csv');
  const text = await response.text();
  expect(text).toContain('Second');
  expect(text).toContain(String.fromCharCode(34, 39) + '=FORMULA()');
});
it('retains audit metadata after a report is removed without retaining report text', async () => {
  const result = await create({ summary: 'Sensitive report summary' });
  await fixture.request('/reports/' + result.id, {
    method: 'DELETE',
    body: { version: 1 },
  });
  const data = (await (await fixture.request('/audit')).json()).data;
  expect(
    data.items.some(
      (item: { event: string }) => item.event === 'report.deleted'
    )
  ).toBe(true);
  expect(JSON.stringify(data)).not.toContain('Sensitive report summary');
});
