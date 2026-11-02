// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { IMPORT_CSV_LIMIT } from '@/lib/csv';
import { IMPORT_APPLY_RATE } from './operations';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

const PASSWORD = 'Test-only-password-2026';
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
async function refused(
  response: Response | Promise<Response>,
  status: number,
  code: string
) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBe(status);
  const error = (await value.json()).error;
  expect(error.code).toBe(code);
  return error;
}
const as = (cookie: string) => (path: string, body?: unknown) =>
  fixture.request(path, {
    method: body === undefined ? 'GET' : 'POST',
    cookie,
    ...(body === undefined ? {} : { body }),
  });
const alice = () => as(fixture.alice.cookie);
const bob = () => as(fixture.bob.cookie);
const withToken = (secret: string) => (path: string, body?: unknown) =>
  fixture.request(path, {
    cookie: '',
    origin: '',
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body }),
    headers: { Authorization: 'Bearer ' + secret },
  });
async function token(scopes: string[]) {
  const minted = await data(
    alice()('/auth/tokens', {
      name: scopes.join(' '),
      password: PASSWORD,
      scopes,
      expiresInDays: 1,
    })
  );
  return minted.secret as string;
}
/** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
async function join(role: string) {
  const invite = await data(
    alice()('/account/team/invitations', { role, expiresInDays: 3 })
  );
  await data(bob()('/account/memberships/accept', { code: invite.code }));
  await data(
    bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
  );
}
const ASSETS =
  'name,equipment_type,location,parent\r\n' +
  'Press 3,Press,"Hall A, bay 2",Line 1\r\n' +
  'Line 1,Line,Hall A,\r\n';
const PARTS = 'sku,name,unit_cost,initial_quantity\r\nB-1,Bearing,12.5,4\r\n';

describe('CSV import API', () => {
  it('previews, then applies the reviewed plan', async () => {
    const preview = await data(alice()('/imports/assets', { csv: ASSETS }));
    expect(preview).toMatchObject({
      kind: 'assets',
      dryRun: true,
      applied: false,
      summary: { rows: 2, create: 2, issues: 0 },
    });
    expect((await data(alice()('/assets'))).total).toBe(0);
    const applied = await data(
      alice()('/imports/assets', {
        csv: ASSETS,
        dryRun: false,
        planHash: preview.planHash,
      })
    );
    expect(applied).toMatchObject({ applied: true, summary: { create: 2 } });
    const assets = (await data(alice()('/assets'))).items;
    const line = assets.find(
      (item: { name: string }) => item.name === 'Line 1'
    );
    expect(
      assets.find((item: { name: string }) => item.name === 'Press 3')
    ).toMatchObject({ parentId: line.id, location: 'Hall A, bay 2' });
    // Later events sort first in the audit log.
    fixture.advance(1000);
    const parts = await data(
      alice()('/imports/parts', { csv: PARTS, dryRun: false })
    );
    expect(parts).toMatchObject({ kind: 'parts', summary: { create: 1 } });
    expect((await data(alice()('/parts'))).items[0]).toMatchObject({
      sku: 'B-1',
      onHand: 4,
      unitCost: 12.5,
    });
    // Events of one import share a timestamp, so compare them without order.
    expect(
      (await data(alice()('/audit?limit=3'))).items
        .map((item: { event: string; metadata: unknown }) =>
          JSON.stringify([item.event, item.metadata])
        )
        .sort()
    ).toEqual(
      [
        [
          'import.applied',
          { kind: 'parts', created: 1, updated: 0, unchanged: 0 },
        ],
        ['part.created', { source: 'import' }],
        ['part.receive', { quantity: 4, balance: 4 }],
      ].map((entry) => JSON.stringify(entry))
    );
  });

  it('publishes header templates as CSV attachments', async () => {
    const assets = await alice()('/imports/assets/template');
    expect(assets.status).toBe(200);
    expect(assets.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(assets.headers.get('Content-Disposition')).toBe(
      'attachment; filename="factorymind-assets-template.csv"'
    );
    // A read like any other: the browser may keep it but revalidates by its ETag.
    expect(assets.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(assets.headers.get('ETag')).toMatch(/^"[0-9a-f]{64}"$/);
    // text() would drop the byte-order mark, so read the bytes.
    const text = async (response: Response) =>
      Buffer.from(await response.arrayBuffer()).toString('utf8');
    expect(await text(assets)).toBe(
      '\uFEFF"name","equipment_type","location","status","parent"\r\n'
    );
    const parts = await alice()('/imports/parts/template');
    expect(await text(parts)).toBe(
      '\uFEFF"sku","name","unit","unit_cost","initial_quantity","reorder_point","reorder_quantity","location"\r\n'
    );
    // A template read back is a valid file with no rows yet.
    const empty = await data(
      alice()('/imports/parts', {
        csv: await text(await alice()('/imports/parts/template')),
      })
    );
    expect(empty.issues).toEqual([
      {
        row: null,
        field: null,
        message: 'The file has no rows below the header.',
      },
    ]);
  });

  it('validates the request and answers issues when applying', async () => {
    for (const body of [
      {},
      { csv: '' },
      { csv: 'x'.repeat(IMPORT_CSV_LIMIT + 1) },
      { csv: ASSETS, dryRun: 'false' },
      { csv: ASSETS, planHash: 'a'.repeat(64) },
      { csv: ASSETS, dryRun: false, planHash: 'not-a-hash' },
      { csv: ASSETS, extra: true },
    ])
      await refused(alice()('/imports/assets', body), 400, 'VALIDATION_ERROR');
    const error = await refused(
      alice()('/imports/parts', {
        csv: 'sku,name,unit_cost\nB-1,,abc\n',
        dryRun: false,
      }),
      400,
      'IMPORT_INVALID'
    );
    expect(error).toEqual({
      code: 'IMPORT_INVALID',
      message: 'The file has 2 issues, so nothing was imported.',
      issues: [
        {
          row: 2,
          field: 'unit_cost',
          message:
            'Use a plain number such as 12.5, without thousands separators or currency symbols.',
        },
        { row: 2, field: 'name', message: 'Required for a new part.' },
      ],
    });
    expect((await data(alice()('/parts'))).total).toBe(0);
    const large = await fixture.request('/imports/assets', {
      method: 'POST',
      body: { csv: '"'.repeat(800001) },
    });
    expect(large.status).toBe(413);
  });

  it('refuses a stale plan with 409 and writes nothing', async () => {
    const created = await data(
      alice()('/assets', { name: 'Line 1', equipmentType: 'Line' })
    );
    const csv = 'name,status\nLine 1,offline\n';
    const preview = await data(alice()('/imports/assets', { csv }));
    await data(
      fixture.request('/assets/' + created.id, {
        method: 'PATCH',
        body: { location: 'Hall B', version: 1 },
      })
    );
    await refused(
      alice()('/imports/assets', {
        csv,
        dryRun: false,
        planHash: preview.planHash,
      }),
      409,
      'PLAN_CHANGED'
    );
    expect(await data(alice()('/assets/' + created.id))).toMatchObject({
      status: 'active',
      version: 2,
    });
  });

  it('budgets applied imports per workspace, refused ones included, but not dry runs', async () => {
    const csv = 'name,equipment_type\nLine 1,Line\n';
    await refused(
      alice()('/imports/assets', { csv: 'name\nLine 1\n', dryRun: false }),
      400,
      'IMPORT_INVALID'
    );
    for (let index = 1; index < IMPORT_APPLY_RATE.maximum; index += 1)
      await data(alice()('/imports/assets', { csv, dryRun: false }));
    const limited = await alice()('/imports/parts', {
      csv: PARTS,
      dryRun: false,
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await data(alice()('/imports/parts', { csv: PARTS }))).dryRun).toBe(
      true
    );
    // Another workspace has its own budget.
    await data(bob()('/imports/parts', { csv: PARTS, dryRun: false }));
    fixture.advance(IMPORT_APPLY_RATE.windowMs);
    await data(alice()('/imports/parts', { csv: PARTS, dryRun: false }));
  });

  it('keeps each account to its own records', async () => {
    await data(
      alice()('/imports/assets', {
        csv: 'name,equipment_type\nLine 1,Line\n',
        dryRun: false,
      })
    );
    const report = await data(
      bob()('/imports/assets', { csv: 'name,equipment_type\nLine 1,Line\n' })
    );
    expect(report.rows[0].action).toBe('create');
    await data(bob()('/imports/parts', { csv: PARTS, dryRun: false }));
    expect((await data(alice()('/parts'))).total).toBe(0);
    expect((await data(bob()('/assets'))).total).toBe(0);
  });

  it('requires the write scope of what is imported', async () => {
    const reader = withToken(await token(['assets:read', 'inventory:read']));
    for (const path of [
      '/imports/assets',
      '/imports/parts',
      '/imports/assets/template',
      '/imports/parts/template',
    ])
      await refused(
        reader(path, path.endsWith('template') ? undefined : { csv: ASSETS }),
        403,
        'INSUFFICIENT_SCOPE'
      );
    const stores = withToken(await token(['inventory:write']));
    expect(
      (await data(stores('/imports/parts', { csv: PARTS, dryRun: false })))
        .applied
    ).toBe(true);
    await refused(
      stores('/imports/assets', { csv: ASSETS }),
      403,
      'INSUFFICIENT_SCOPE'
    );
  });

  it('lets technicians import parts but only planners import assets', async () => {
    await join('technician');
    await data(bob()('/imports/parts', { csv: PARTS, dryRun: false }));
    expect((await bob()('/imports/parts/template')).status).toBe(200);
    await refused(
      bob()('/imports/assets', { csv: ASSETS }),
      403,
      'ROLE_FORBIDDEN'
    );
    await refused(bob()('/imports/assets/template'), 403, 'ROLE_FORBIDDEN');
    // Records land in the owner's workspace, attributed to the member.
    expect((await data(alice()('/parts'))).items[0].sku).toBe('B-1');
    const audit = (await data(alice()('/audit?limit=10'))).items;
    expect(
      audit.find((item: { event: string }) => item.event === 'import.applied')
    ).toMatchObject({ actorId: fixture.bob.id, actorName: 'bob' });
  });
});
