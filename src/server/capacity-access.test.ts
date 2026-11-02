// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildCapacity, type Planning } from './operations/capacity';
import {
  cells,
  data,
  fixture,
  order,
  PASSWORD,
  refused,
  send,
  setupCapacityFixture,
  workshop,
} from './capacity.fixtures';

setupCapacityFixture();

describe('who may read capacity', () => {
  it('keeps each workspace to itself and needs work-orders:read', async () => {
    await workshop();
    await order({
      craft: 'Mechanical',
      estimatedHours: 5,
      scheduledWeek: '2026-W44',
    });
    const other = await data(
      send('/planning/capacity', undefined, 'GET', fixture.bob.cookie)
    );
    expect(other.crafts).toEqual([]);
    expect(other.technicians).toEqual([]);
    expect(cells({ load: other.totals })[0]).toEqual([0, 0, 0, false]);
    const token = async (scopes: string[]) =>
      (
        await data(
          send('/auth/tokens', {
            name: scopes.join(' '),
            password: PASSWORD,
            scopes,
            expiresInDays: 1,
          })
        )
      ).secret as string;
    const read = (secret: string) =>
      fixture.request('/planning/capacity', {
        cookie: '',
        origin: '',
        headers: { Authorization: 'Bearer ' + secret },
      });
    const reader = await data(read(await token(['work-orders:read'])));
    expect(reader.totals[0].plannedHours).toBe(5);
    await refused(
      read(await token(['assets:read'])),
      403,
      'INSUFFICIENT_SCOPE'
    );
  });

  it('is open to viewers in a shared workspace', async () => {
    const invite = await data(
      send('/account/team/invitations', { role: 'viewer', expiresInDays: 3 })
    );
    const bob = (path: string, body?: unknown) =>
      send(path, body, body === undefined ? 'GET' : 'POST', fixture.bob.cookie);
    await data(bob('/account/memberships/accept', { code: invite.code }));
    await data(
      bob('/account/memberships/active', { workspaceId: fixture.alice.id })
    );
    await order({ estimatedHours: 2, scheduledWeek: '2026-W45' });
    const report = await data(bob('/planning/capacity?weeks=2'));
    expect(report.totals[1].plannedHours).toBe(2);
  });
});

describe('capacity arithmetic', () => {
  const planning = (orders: Planning['orders']): Planning => ({
    weeks: ['2026-W44'],
    crewHours: 0,
    crafts: new Map(),
    technicians: new Map(),
    orders,
  });
  it('counts orders after the horizon as later work only', () => {
    const report = buildCapacity(
      planning([
        {
          id: 'o1',
          title: 'Later',
          priority: 'low',
          status: 'open',
          dueAt: null,
          createdAt: '2026-10-01T00:00:00.000Z',
          version: 1,
          craftId: null,
          assigneeId: null,
          estimatedHours: null,
          week: '2026-W45',
          riskClass: null,
        },
      ])
    );
    expect(report.later).toEqual({ orders: 1, estimatedHours: 0 });
    expect(report.backlog.orders).toBe(0);
    expect(report.crafts).toEqual([]);
    expect(report.warnings).toEqual([]);
  });
});
