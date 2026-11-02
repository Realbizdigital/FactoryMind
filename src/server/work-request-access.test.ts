// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  accept,
  alice,
  bob,
  data,
  decline,
  fixture,
  join,
  machine,
  refused,
  report,
  setupWorkRequestFixture,
  token,
  withToken,
} from './work-requests.fixtures';

setupWorkRequestFixture();

describe('access to work requests', () => {
  it('keeps viewers from accepting or declining', async () => {
    await join('viewer');
    const request = await data(
      report({ title: 'Guard loose' }, fixture.bob.cookie)
    );
    expect((await data(bob()('/work-requests'))).total).toBe(1);
    expect((await data(bob()('/work-requests/' + request.id))).id).toBe(
      request.id
    );
    await refused(
      bob()(`/work-requests/${request.id}/accept`, { version: 1 }),
      403,
      'ROLE_FORBIDDEN'
    );
    await refused(
      bob()(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'No',
      }),
      403,
      'ROLE_FORBIDDEN'
    );
    expect(await data(alice()('/work-requests/' + request.id))).toMatchObject({
      status: 'open',
      version: 1,
    });
  });

  it('requires requests:write to report and the work-order scopes to read and triage', async () => {
    const request = await data(report({ title: 'Valve stuck' }));
    const reporter = withToken((await token(['requests:write'])).secret);
    const reader = withToken((await token(['work-orders:read'])).secret);
    const planner = withToken(
      (await token(['work-orders:read', 'work-orders:write'])).secret
    );
    expect((await reporter('/work-requests')).status).toBe(403);
    expect((await reporter('/work-requests/' + request.id)).status).toBe(403);
    expect(
      (await reporter(`/work-requests/${request.id}/accept`, { version: 1 }))
        .status
    ).toBe(403);
    expect((await data(reader('/work-requests'))).total).toBe(1);
    await refused(reader('/work-requests', { title: 'No scope' }), 403);
    await refused(
      reader(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'x',
      }),
      403
    );
    await refused(planner('/work-requests', { title: 'No scope' }), 403);
    expect(
      (
        await data(
          planner(`/work-requests/${request.id}/accept`, { version: 1 })
        )
      ).workRequest
    ).toMatchObject({
      status: 'accepted',
      decidedBy: null,
      decidedByName: 'alice',
    });
  });

  it('keeps requests private to the workspace', async () => {
    const request = await data(report({ title: 'Pump cavitating' }));
    expect((await bob()('/work-requests/' + request.id)).status).toBe(404);
    await refused(
      bob()(`/work-requests/${request.id}/accept`, { version: 1 }),
      404
    );
    await refused(
      bob()(`/work-requests/${request.id}/decline`, {
        version: 1,
        reason: 'Not mine',
      }),
      404
    );
    expect((await data(bob()('/work-requests'))).total).toBe(0);
    const theirs = await data(
      report({ title: 'Pump cavitating' }, fixture.bob.cookie)
    );
    expect(theirs.number).toBe('WR-000001');
    await refused(alice()('/work-requests/not-an-id'), 400);
  });
});

describe('listing work requests', () => {
  it('filters by status, asset and urgency and sorts the triage queue', async () => {
    const conveyor = await machine();
    const low = await data(report({ title: 'Paint chipped', urgency: 'low' }));
    const urgent = await data(
      report({ assetId: conveyor.id, title: 'Belt torn', urgency: 'urgent' })
    );
    const normal = await data(report({ title: 'Door sticks' }));
    const later = await data(
      report({ assetId: conveyor.id, title: 'Sensor dirty', urgency: 'urgent' })
    );
    const declined = await data(
      report({ title: 'Wants a radio', urgency: 'low' })
    );
    await data(decline(declined, 'Not maintenance'));
    await data(accept(normal));
    const ids = async (query: string) =>
      (await data(alice()('/work-requests' + query))).items.map(
        (item: { id: string }) => item.id
      );
    expect(await ids('')).toEqual([
      declined.id,
      later.id,
      normal.id,
      urgent.id,
      low.id,
    ]);
    expect(await ids('?status=open&sort=triage')).toEqual([
      urgent.id,
      later.id,
      low.id,
    ]);
    expect(await ids('?status=decided')).toEqual([declined.id, normal.id]);
    expect(await ids('?status=declined')).toEqual([declined.id]);
    expect(await ids('?assetId=' + conveyor.id)).toEqual([later.id, urgent.id]);
    expect(await ids('?urgency=low&status=open')).toEqual([low.id]);
    const page = await data(alice()('/work-requests?limit=2&offset=1'));
    expect(page).toMatchObject({ total: 5, limit: 2, offset: 1 });
    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      later.id,
      normal.id,
    ]);
    await refused(alice()('/work-requests?status=closed'), 400);
    await refused(alice()('/work-requests?sort=oldest'), 400);
  });
});
