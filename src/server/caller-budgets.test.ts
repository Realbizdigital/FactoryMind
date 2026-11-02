// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import {
  ASSET_HEALTH_RATE,
  createAsset,
  ENERGY_RATE,
  IMPORT_APPLY_RATE,
  IMPORT_APPLY_WORKSPACE_RATE,
  IMPORT_PREVIEW_RATE,
  importParts,
  LEVEL_APPLY_RATE,
  LEVEL_APPLY_WORKSPACE_RATE,
  OPTIMISATION_RATE,
  SCORECARD_RATE,
} from './operations';
import { assetSchema } from './contracts';
import { AUDIT_VERIFY_RATE, AUDIT_VERIFY_WORKSPACE_RATE } from './audit';

const PASSWORD = 'Test-only-password-2026';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

type Call = (path: string, body?: unknown) => Promise<Response>;
const as =
  (cookie: string): Call =>
  (path, body) =>
    fixture.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      cookie,
      ...(body === undefined ? {} : { body }),
    });
const alice = () => as(fixture.alice.cookie);
const bob = () => as(fixture.bob.cookie);
async function data(response: Response | Promise<Response>) {
  const value = await response;
  expect(value.status, await value.clone().text()).toBeLessThan(300);
  return (await value.json()).data;
}
/** One of Alice's API tokens with `scopes`. */
async function token(scopes: string[]): Promise<Call> {
  const minted = await data(
    alice()('/auth/tokens', {
      name: scopes.join(' '),
      password: PASSWORD,
      scopes,
      expiresInDays: 1,
    })
  );
  return (path, body) =>
    fixture.request(path, {
      cookie: '',
      origin: '',
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body }),
      headers: { Authorization: 'Bearer ' + minted.secret },
    });
}
/** Alice invites Bob with `role`; Bob joins and switches to her workspace. */
async function invite(role: string) {
  const invitation = await data(
    alice()('/account/team/invitations', { role, expiresInDays: 3 })
  );
  await data(bob()('/account/memberships/accept', { code: invitation.code }));
  await data(
    bob()('/account/memberships/active', { workspaceId: fixture.alice.id })
  );
}
/** Send `count` requests, none of which may be refused for the budget. */
async function spend(send: () => Promise<Response>, count: number) {
  for (let index = 0; index < count; index += 1)
    expect((await send()).status).not.toBe(429);
}
async function limited(response: Promise<Response>) {
  const value = await response;
  expect(value.status).toBe(429);
  expect((await value.json()).error.code).toBe('RATE_LIMITED');
  expect(Number(value.headers.get('Retry-After'))).toBeGreaterThan(0);
}

describe('budgets with a workspace ceiling', () => {
  const writes = [
    {
      name: 'applied imports',
      role: 'technician',
      scope: 'inventory:write',
      rate: IMPORT_APPLY_RATE,
      ceiling: IMPORT_APPLY_WORKSPACE_RATE,
      // A refused import plans the file all the same, so it counts.
      sender: async () => (call: Call) =>
        call('/imports/parts', { csv: 'sku\n', dryRun: false }),
    },
    {
      name: 'applied levellings',
      role: 'technician',
      scope: 'work-orders:write',
      rate: LEVEL_APPLY_RATE,
      ceiling: LEVEL_APPLY_WORKSPACE_RATE,
      sender: async () => {
        const { planId } = await data(
          alice()('/planning/schedule/level', { weeks: 1 })
        );
        return (call: Call) =>
          call('/planning/schedule/level', { weeks: 1, apply: true, planId });
      },
    },
    {
      // Planners hold audit:read, so they could use up the owner's verifications.
      name: 'audit verifications',
      role: 'planner',
      scope: 'audit:read',
      rate: AUDIT_VERIFY_RATE,
      ceiling: AUDIT_VERIFY_WORKSPACE_RATE,
      sender: async () => (call: Call) => call('/audit/verify'),
    },
  ];

  it.each(writes)(
    'budgets $name per caller, under a workspace ceiling no one caller reaches',
    async ({ role, scope, rate, ceiling, sender }) => {
      await invite(role);
      const send = await sender();
      await spend(() => send(bob()), rate.maximum);
      await limited(send(bob()));
      // The owner and each of her tokens keep budgets of their own...
      const tokens = [await token([scope]), await token([scope])];
      for (const caller of [alice(), ...tokens])
        await spend(() => send(caller), rate.maximum);
      // ...until callers together reach the workspace's ceiling.
      expect(ceiling).toEqual({ ...rate, maximum: 4 * rate.maximum });
      await limited(send(await token([scope])));
      fixture.advance(rate.windowMs);
      expect((await send(alice())).status).not.toBe(429);
    }
  );

  it('budgets dry runs per caller, apart from applied imports', () => {
    const preview = (caller: string, dryRun = true) =>
      importParts(
        fixture.db,
        fixture.alice.id,
        caller,
        { csv: 'sku,name\nP-1,Pump\n', dryRun },
        fixture.now()
      );
    for (let index = 0; index < IMPORT_PREVIEW_RATE.maximum; index += 1)
      preview(fixture.bob.id);
    expect(() => preview(fixture.bob.id)).toThrow(
      expect.objectContaining({ status: 429, code: 'RATE_LIMITED' })
    );
    expect(preview(fixture.alice.id).dryRun).toBe(true);
    expect(preview(fixture.bob.id, false).applied).toBe(true);
  });
});

describe('analyses', () => {
  const analyses = [
    {
      name: 'stock optimisation',
      rate: OPTIMISATION_RATE,
      path: () => '/inventory/optimisation',
    },
    {
      name: 'scorecards',
      rate: SCORECARD_RATE,
      path: () => '/reports/scorecard',
    },
    {
      name: 'energy performance',
      rate: ENERGY_RATE,
      path: () => {
        const meter = createAsset(
          fixture.db,
          fixture.alice.id,
          assetSchema.parse({ name: 'Press A', equipmentType: 'Press' }),
          fixture.now()
        );
        return `/energy/performance?assetIds=${meter.id}&metric=energy_kwh`;
      },
    },
    {
      name: 'asset health indexes',
      rate: ASSET_HEALTH_RATE,
      path: () => '/assets/health',
    },
  ];

  it.each(analyses)(
    'budgets $name per caller, so a member never spends the owner’s',
    async ({ rate, path }) => {
      await invite('viewer');
      const url = path();
      await spend(() => bob()(url), rate.maximum);
      await limited(bob()(url));
      expect((await alice()(url)).status).toBe(200);
      fixture.advance(rate.windowMs);
      expect((await bob()(url)).status).toBe(200);
    }
  );
});
