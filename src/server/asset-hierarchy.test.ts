// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { ASSET_MAX_DEPTH } from './operations';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
const send = (path: string, body?: unknown, method = 'POST') =>
  fixture.request(path, { method, ...(body === undefined ? {} : { body }) });
const create = (name: string, parentId?: string, status?: string) =>
  data(
    send('/assets', {
      name,
      equipmentType: 'Equipment',
      ...(parentId ? { parentId } : {}),
      ...(status ? { status } : {}),
    })
  );
const move = (id: string, parentId: string | null, version: number) =>
  send('/assets/' + id, { parentId, version }, 'PATCH');
const names = (items: { name: string }[]) => items.map((item) => item.name);

/** Site > Line > (Press, Robot), Press > Die. */
async function plant() {
  const site = await create('Site');
  const line = await create('Line', site.id);
  const press = await create('Press', line.id);
  const robot = await create('Robot', line.id, 'maintenance');
  const die = await create('Die', press.id, 'offline');
  return { site, line, press, robot, die };
}

describe('asset hierarchy', () => {
  it('places assets under parents and reports ancestors, descendants and status totals', async () => {
    const { site, line, press, die } = await plant();
    expect(line.parentId).toBe(site.id);
    expect(site.parentId).toBeNull();
    const tree = await data(
      fixture.request('/assets/' + line.id + '/hierarchy')
    );
    expect(tree.asset.id).toBe(line.id);
    expect(names(tree.ancestors)).toEqual(['Site']);
    expect(
      tree.descendants.map((item: { name: string; depth: number }) => [
        item.name,
        item.depth,
      ])
    ).toEqual([
      ['Press', 1],
      ['Robot', 1],
      ['Die', 2],
    ]);
    expect(tree.totals).toEqual({
      assets: 4,
      byStatus: { active: 2, maintenance: 1, offline: 1, retired: 0 },
    });
    const leaf = await data(
      fixture.request('/assets/' + die.id + '/hierarchy')
    );
    expect(names(leaf.ancestors)).toEqual(['Site', 'Line', 'Press']);
    expect(leaf.descendants).toEqual([]);
    const children = await data(fixture.request('/assets?parentId=' + line.id));
    expect(children.total).toBe(2);
    expect(names(children.items).sort()).toEqual(['Press', 'Robot']);
    expect(
      (await data(fixture.request('/assets?parentId=' + press.id))).total
    ).toBe(1);
  });

  it('moves subtrees, detaches them and audits the move', async () => {
    const { site, line, press, die } = await plant();
    const other = await create('Second line', site.id);
    const moved = await data(move(press.id, other.id, press.version));
    expect(moved).toMatchObject({ parentId: other.id, version: 2 });
    expect(
      names(
        (await data(fixture.request('/assets/' + die.id + '/hierarchy')))
          .ancestors
      )
    ).toEqual(['Site', 'Second line', 'Press']);
    expect(
      (await data(fixture.request('/assets/' + line.id + '/hierarchy'))).totals
        .assets
    ).toBe(2);
    const detached = await data(move(press.id, null, 2));
    expect(detached.parentId).toBeNull();
    // Renaming keeps the parent.
    const renamed = await data(
      send('/assets/' + die.id, { name: 'Die 7', version: 1 }, 'PATCH')
    );
    expect(renamed.parentId).toBe(press.id);
    const audit = (await data(fixture.request('/audit?limit=100'))).items.find(
      (item: { event: string; resourceId: string }) =>
        item.event === 'asset.updated' && item.resourceId === press.id
    );
    expect(audit.metadata).toMatchObject({ moved: true });
  });

  it('rejects cycles, foreign parents and trees deeper than the limit', async () => {
    const { site, line, die } = await plant();
    for (const [target, parent] of [
      [site, site],
      [site, line],
      [site, die],
    ]) {
      const response = await move(target.id, parent.id, target.version);
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('ASSET_CYCLE');
    }
    const foreign = (
      await (
        await fixture.request('/assets', {
          method: 'POST',
          cookie: fixture.bob.cookie,
          body: { name: 'Foreign', equipmentType: 'Pump' },
        })
      ).json()
    ).data;
    expect((await move(line.id, foreign.id, 1)).status).toBe(404);
    expect(
      (
        await send('/assets', {
          name: 'Orphan',
          equipmentType: 'Pump',
          parentId: foreign.id,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await fixture.request('/assets/' + line.id + '/hierarchy', {
          cookie: fixture.bob.cookie,
        })
      ).status
    ).toBe(404);
    // Build a chain that fills every allowed level.
    let parent = site.id;
    const chain = [];
    for (let level = 2; level <= ASSET_MAX_DEPTH; level += 1) {
      const next = await create('Level ' + level, parent);
      chain.push(next);
      parent = next.id;
    }
    const tooDeep = await send('/assets', {
      name: 'Too deep',
      equipmentType: 'Pump',
      parentId: parent,
    });
    expect(tooDeep.status).toBe(409);
    expect((await tooDeep.json()).error.code).toBe('HIERARCHY_TOO_DEEP');
    // Line has two levels below it (Press > Die), so it cannot go under level 4.
    const deepMove = await move(line.id, chain[2].id, line.version);
    expect(deepMove.status).toBe(409);
    expect((await deepMove.json()).error.code).toBe('HIERARCHY_TOO_DEEP');
    expect(
      (await data(move(line.id, chain[1].id, line.version))).parentId
    ).toBe(chain[1].id);
    expect(() =>
      fixture.db
        .prepare('UPDATE assets SET parent_id = id WHERE id = ?')
        .run(site.id)
    ).toThrow(/CHECK constraint/);
  });

  it('filters work orders by an asset and everything below it', async () => {
    const { site, line, press, die } = await plant();
    for (const [title, assetId] of [
      ['Site survey', site.id],
      ['Line audit', line.id],
      ['Press seal', press.id],
      ['Die change', die.id],
    ])
      await data(send('/work-orders', { title, assetId }));
    await data(send('/work-orders', { title: 'Unassigned' }));
    const titles = async (query: string) =>
      names(
        (await data(fixture.request('/work-orders?' + query))).items.map(
          (item: { title: string }) => ({ name: item.title })
        )
      ).sort();
    expect(await titles('assetId=' + line.id)).toEqual(['Line audit']);
    expect(
      await titles('assetId=' + line.id + '&includeDescendants=true')
    ).toEqual(['Die change', 'Line audit', 'Press seal']);
    expect(
      (
        await data(
          fixture.request(
            '/work-orders?assetId=' + press.id + '&includeDescendants=true'
          )
        )
      ).total
    ).toBe(2);
    expect(
      (await fixture.request('/work-orders?includeDescendants=true')).status
    ).toBe(400);
  });

  it('keeps asset-bound tokens out of the hierarchy', async () => {
    const { line, press } = await plant();
    const minted = await data(
      send('/auth/tokens', {
        name: 'Press collector',
        password: 'Test-only-password-2026',
        scopes: ['assets:read'],
        assetId: press.id,
        expiresInDays: 1,
      })
    );
    const as = (path: string) =>
      fixture.request(path, {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + minted.secret },
      });
    for (const response of [
      await as('/assets/' + press.id + '/hierarchy'),
      await as('/assets?parentId=' + line.id),
    ]) {
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('ASSET_BOUND_TOKEN');
    }
    // The bound asset itself stays readable, including its parent ID.
    expect((await data(as('/assets/' + press.id))).parentId).toBe(line.id);
    expect((await as('/assets/' + line.id + '/hierarchy')).status).toBe(404);
  });
});
