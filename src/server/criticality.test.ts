// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { assessRisk } from '@/lib/criticality';
import { runAsActor } from './audit';
import {
  acceptWorkRequest,
  assessCriticality,
  assetHierarchy,
  createAsset,
  createOrder,
  createWorkRequest,
  criticalityReport,
  CRITICALITY_REPORT_ASSET_LIMIT,
  getAsset,
  listAssets,
  patchAsset,
  patchSlaTarget,
} from './operations';
import {
  assetPatchSchema,
  assetSchema,
  criticalityAssessmentSchema,
  orderSchema,
  workRequestAcceptSchema,
  workRequestSchema,
} from './contracts';

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
});

const alice = () => fixture.alice.id;
const iso = (time: number) => new Date(time).toISOString();
const asset = (
  name = 'Boiler 1',
  input: Record<string, unknown> = {},
  owner = alice()
) =>
  createAsset(
    fixture.db,
    owner,
    assetSchema.parse({ name, equipmentType: 'Boiler', ...input }),
    fixture.now()
  );
const scores = {
  safety: 5,
  environment: 2,
  production: 3,
  cost: 1,
  likelihood: 3,
};
function assess(
  assetId: string,
  input: Record<string, unknown> = {},
  owner = alice()
) {
  const version =
    getAsset(fixture.db, owner, assetId).criticality?.version ?? 0;
  return assessCriticality(
    fixture.db,
    owner,
    assetId,
    criticalityAssessmentSchema.parse({ ...scores, version, ...input }),
    fixture.now()
  );
}
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('Expected the operation to be refused.');
};
const events = () =>
  fixture.db
    .prepare(
      "SELECT resource_id, metadata_json, actor_id FROM audit_events WHERE user_id = ? AND event = 'asset_criticality.assessed' ORDER BY seq"
    )
    .all(alice())
    .map((row) => ({
      resourceId: row.resource_id,
      actorId: row.actor_id,
      ...JSON.parse(String(row.metadata_json)),
    }));

describe('criticality assessments', () => {
  it('has none until assessed, then derives risk, class and default priority', () => {
    const boiler = asset();
    expect(boiler.criticality).toBeNull();
    const assessed = assess(boiler.id, {
      note: 'Steam release at the operator panel',
    });
    expect(assessed).toEqual({
      assetId: boiler.id,
      ...scores,
      consequence: 5,
      riskScore: 15,
      riskClass: 'A',
      defaultPriority: 'high',
      note: 'Steam release at the operator panel',
      assessedAt: iso(fixture.now()),
      assessedByName: 'alice',
      version: 1,
    });
    // The assessment is part of the asset wherever the asset is read.
    expect(getAsset(fixture.db, alice(), boiler.id).criticality).toEqual(
      assessed
    );
    fixture.advance(1000);
    const valve = asset('Relief valve', { parentId: boiler.id });
    expect(
      assetHierarchy(fixture.db, alice(), valve.id).ancestors[0].criticality
    ).toEqual(assessed);
    expect(
      listAssets(fixture.db, alice(), { limit: 10, offset: 0 }).items.map(
        (item) => item.criticality?.riskClass ?? null
      )
    ).toEqual([null, 'A']);
  });

  it('replaces the assessment on reassessment and logs each one with the class it replaced', () => {
    const boiler = asset();
    assess(boiler.id);
    fixture.advance(86400000);
    const reassessed = assess(boiler.id, { safety: 2, likelihood: 2 });
    expect(reassessed).toMatchObject({
      consequence: 3,
      riskScore: 6,
      riskClass: 'C',
      defaultPriority: 'low',
      note: '',
      assessedAt: iso(fixture.now()),
      version: 2,
    });
    // A reassessment leaves the asset record itself alone.
    expect(getAsset(fixture.db, alice(), boiler.id).version).toBe(1);
    expect(events()).toEqual([
      {
        resourceId: boiler.id,
        actorId: null,
        ...scores,
        riskScore: 15,
        riskClass: 'A',
        previousRiskClass: null,
        version: 1,
      },
      {
        resourceId: boiler.id,
        actorId: null,
        ...scores,
        safety: 2,
        likelihood: 2,
        riskScore: 6,
        riskClass: 'C',
        previousRiskClass: 'A',
        version: 2,
      },
    ]);
  });

  it('names the member who assessed in a shared workspace', () => {
    const boiler = asset();
    const assessed = runAsActor(fixture.bob.id, () => assess(boiler.id));
    expect(assessed.assessedByName).toBe('bob');
    expect(events()[0].actorId).toBe(fixture.bob.id);
  });

  it("refuses stale versions and keeps each workspace's assessments to itself", () => {
    const boiler = asset();
    assess(boiler.id);
    for (const version of [0, 2])
      expect(code(() => assess(boiler.id, { version }))).toBe(
        'VERSION_CONFLICT'
      );
    // Bob cannot assess or see Alice's asset, and his own assets stay unassessed.
    expect(code(() => assess(boiler.id, { version: 1 }, fixture.bob.id))).toBe(
      'NOT_FOUND'
    );
    const own = asset('Bob boiler', {}, fixture.bob.id);
    expect(
      listAssets(fixture.db, fixture.bob.id, {
        limit: 10,
        offset: 0,
        riskClass: 'A',
      }).items
    ).toEqual([]);
    expect(own.criticality).toBeNull();
    expect(
      criticalityReport(fixture.db, fixture.bob.id).unassessed.assets
    ).toBe(1);
  });

  it('filters assets by class', () => {
    const high = asset('Boiler');
    const middle = asset('Conveyor');
    const low = asset('Fan');
    asset('Unassessed pump');
    assess(high.id);
    assess(middle.id, { safety: 2, production: 4, likelihood: 2 });
    assess(low.id, { safety: 1, production: 2, likelihood: 1 });
    const names = (riskClass?: 'A' | 'B' | 'C') =>
      listAssets(fixture.db, alice(), {
        limit: 10,
        offset: 0,
        riskClass,
      }).items.map((item) => item.name);
    expect(names('A')).toEqual(['Boiler']);
    expect(names('B')).toEqual(['Conveyor']);
    expect(names('C')).toEqual(['Fan']);
    expect(names()).toHaveLength(4);
    expect(
      listAssets(fixture.db, alice(), { limit: 1, offset: 0, riskClass: 'B' })
        .total
    ).toBe(1);
  });

  it('bounds the scores and the note in the contract', () => {
    const parse = (input: Record<string, unknown>) =>
      criticalityAssessmentSchema.safeParse({ ...scores, version: 0, ...input })
        .success;
    expect(parse({})).toBe(true);
    for (const value of [0, 6, 2.5, '3', null])
      expect(parse({ safety: value })).toBe(false);
    expect(parse({ likelihood: undefined })).toBe(false);
    expect(parse({ note: 'x'.repeat(1001) })).toBe(false);
    expect(parse({ riskClass: 'A' })).toBe(false);
    expect(parse({ version: -1 })).toBe(false);
  });
});

describe('risk classes', () => {
  it('derives the same risk and class in the database as in the library, for every score', () => {
    const boiler = asset();
    assess(boiler.id);
    const update = fixture.db.prepare(
      'UPDATE asset_criticality SET safety = ?, environment = ?, production = ?, cost = ?, likelihood = ? WHERE asset_id = ?'
    );
    const read = fixture.db.prepare(
      'SELECT risk_score, risk_class FROM asset_criticality WHERE asset_id = ?'
    );
    const range = [1, 2, 3, 4, 5];
    let checked = 0;
    for (const safety of range)
      for (const environment of range)
        for (const production of range)
          for (const cost of range)
            for (const likelihood of range) {
              update.run(
                safety,
                environment,
                production,
                cost,
                likelihood,
                boiler.id
              );
              const derived = assessRisk({
                safety,
                environment,
                production,
                cost,
                likelihood,
              });
              const row = read.get(boiler.id)!;
              expect([Number(row.risk_score), String(row.risk_class)]).toEqual([
                derived.riskScore,
                derived.riskClass,
              ]);
              checked += 1;
            }
    expect(checked).toBe(3125);
  });

  it('puts the class boundaries where they are documented', () => {
    const at = (consequence: number, likelihood: number) =>
      assessRisk({
        safety: consequence,
        environment: 1,
        production: 1,
        cost: 1,
        likelihood,
      }).riskClass;
    expect([at(5, 3), at(3, 5), at(5, 5)]).toEqual(['A', 'A', 'A']);
    expect([at(4, 3), at(2, 4), at(4, 2)]).toEqual(['B', 'B', 'B']);
    expect([at(3, 2), at(1, 5), at(1, 1)]).toEqual(['C', 'C', 'C']);
  });

  it('keeps scores in range and derived values out of reach in the schema itself', () => {
    const boiler = asset();
    assess(boiler.id);
    expect(() =>
      fixture.db
        .prepare(
          'UPDATE asset_criticality SET likelihood = 6 WHERE asset_id = ?'
        )
        .run(boiler.id)
    ).toThrow(/CHECK constraint failed/);
    expect(() =>
      fixture.db
        .prepare(
          "UPDATE asset_criticality SET risk_class = 'C' WHERE asset_id = ?"
        )
        .run(boiler.id)
    ).toThrow(/generated column/);
  });
});

describe('criticality report', () => {
  it('counts assets in the risk matrix and lists them by class, without retired ones', () => {
    const boiler = asset('Boiler');
    const press = asset('Press');
    const fan = asset('Fan');
    const old = asset('Old boiler');
    asset('Pump');
    assess(boiler.id);
    assess(press.id, { likelihood: 4 });
    assess(fan.id, { safety: 1, production: 2, likelihood: 1 });
    assess(old.id);
    patchAsset(
      fixture.db,
      alice(),
      old.id,
      assetPatchSchema.parse({ status: 'retired', version: 1 }),
      fixture.now()
    );
    const report = criticalityReport(fixture.db, alice());
    expect(report.matrix).toHaveLength(25);
    expect(report.matrix.slice(0, 2)).toEqual([
      {
        likelihood: 5,
        consequence: 1,
        riskScore: 5,
        riskClass: 'C',
        assets: 0,
      },
      {
        likelihood: 5,
        consequence: 2,
        riskScore: 10,
        riskClass: 'B',
        assets: 0,
      },
    ]);
    // A catastrophic failure that is rare still ranks below a likely, serious one.
    expect(report.matrix.at(-1)).toMatchObject({
      likelihood: 1,
      consequence: 5,
      riskScore: 5,
      riskClass: 'C',
    });
    expect(report.matrix.filter((cell) => cell.assets)).toEqual([
      {
        likelihood: 4,
        consequence: 5,
        riskScore: 20,
        riskClass: 'A',
        assets: 1,
      },
      {
        likelihood: 3,
        consequence: 5,
        riskScore: 15,
        riskClass: 'A',
        assets: 1,
      },
      {
        likelihood: 1,
        consequence: 2,
        riskScore: 2,
        riskClass: 'C',
        assets: 1,
      },
    ]);
    expect(
      report.classes.map(
        ({ riskClass, minimumRisk, defaultPriority, assets }) => [
          riskClass,
          minimumRisk,
          defaultPriority,
          assets,
        ]
      )
    ).toEqual([
      ['A', 15, 'high', 2],
      ['B', 8, 'medium', 0],
      ['C', 1, 'low', 1],
    ]);
    // Highest risk first.
    expect(report.classes[0].items).toEqual([
      {
        assetId: press.id,
        name: 'Press',
        equipmentType: 'Boiler',
        status: 'active',
        consequence: 5,
        likelihood: 4,
        riskScore: 20,
        assessedAt: iso(fixture.now()),
      },
      expect.objectContaining({ name: 'Boiler', riskScore: 15 }),
    ]);
    expect(report.unassessed).toEqual({
      assets: 1,
      items: [
        expect.objectContaining({
          name: 'Pump',
          consequence: null,
          likelihood: null,
          riskScore: null,
          assessedAt: null,
        }),
      ],
      truncated: false,
    });
  });

  it('lists a bounded number of assets per class', () => {
    for (let index = 0; index <= CRITICALITY_REPORT_ASSET_LIMIT; index += 1)
      asset('Pump ' + String(index).padStart(3, '0'));
    const report = criticalityReport(fixture.db, alice());
    expect(report.unassessed.assets).toBe(CRITICALITY_REPORT_ASSET_LIMIT + 1);
    expect(report.unassessed.items).toHaveLength(
      CRITICALITY_REPORT_ASSET_LIMIT
    );
    expect(report.unassessed.items[0].name).toBe('Pump 000');
    expect(report.unassessed.truncated).toBe(true);
  });
});

describe('default priority', () => {
  /** One asset per class, plus one never assessed. */
  function assets() {
    const a = asset('Boiler');
    const b = asset('Conveyor');
    const c = asset('Fan');
    assess(a.id);
    assess(b.id, { safety: 2, production: 4, likelihood: 2 });
    assess(c.id, { safety: 1, production: 2, likelihood: 1 });
    return { a, b, c, none: asset('Pump') };
  }
  const order = (input: Record<string, unknown>) =>
    createOrder(
      fixture.db,
      alice(),
      orderSchema.parse({ title: 'Inspect', ...input }),
      fixture.now()
    );

  it("opens work at its asset's class priority unless one is given", () => {
    const { a, b, c, none } = assets();
    expect(
      [a, b, c, none].map((target) => order({ assetId: target.id }).priority)
    ).toEqual(['high', 'medium', 'low', 'medium']);
    expect(order({}).priority).toBe('medium');
    expect(order({ assetId: a.id, priority: 'low' }).priority).toBe('low');
    expect(order({ assetId: c.id, priority: 'critical' }).priority).toBe(
      'critical'
    );
  });

  it('runs the service-level clocks of the priority criticality chose', () => {
    const { a, c } = assets();
    patchSlaTarget(
      fixture.db,
      alice(),
      'high',
      { responseHours: 2, resolutionHours: 24, version: 0 },
      fixture.now()
    );
    expect(order({ assetId: a.id }).sla.response).toMatchObject({
      targetHours: 2,
      state: 'on_track',
    });
    // Low has no targets here, so work on a class C asset is not measured.
    expect(order({ assetId: c.id }).sla).toEqual({
      response: null,
      resolution: null,
    });
  });

  it('accepts a request at the more urgent of its urgency and its asset class', () => {
    const { a, b, c, none } = assets();
    const actor = { memberId: null, tokenId: null, readsRequests: true };
    let reported = 0;
    const accept = (
      urgency: string,
      assetId: string | null,
      input: Record<string, unknown> = {}
    ) => {
      const request = createWorkRequest(
        fixture.db,
        alice(),
        actor,
        workRequestSchema.parse({
          title: `Noise ${(reported += 1)}`,
          urgency,
          assetId,
        }),
        fixture.now()
      );
      return acceptWorkRequest(
        fixture.db,
        alice(),
        actor,
        request.id,
        workRequestAcceptSchema.parse({ version: request.version, ...input }),
        fixture.now()
      ).workOrder.priority;
    };
    expect(accept('low', a.id)).toBe('high');
    expect(accept('urgent', c.id)).toBe('high');
    expect(accept('normal', c.id)).toBe('medium');
    expect(accept('low', b.id)).toBe('medium');
    expect(accept('low', none.id)).toBe('low');
    expect(accept('low', null)).toBe('low');
    // The triager's choice wins, and an asset chosen at triage sets the class.
    expect(accept('low', a.id, { priority: 'low' })).toBe('low');
    expect(accept('low', c.id, { assetId: a.id })).toBe('high');
    expect(accept('normal', a.id, { assetId: null })).toBe('medium');
  });
});
