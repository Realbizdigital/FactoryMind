// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  acceptWorkRequest,
  createOrder,
  createWorkRequest,
  criticalityReport,
  CRITICALITY_REPORT_ASSET_LIMIT,
  patchAsset,
  patchSlaTarget,
} from './operations';
import {
  assetPatchSchema,
  orderSchema,
  workRequestAcceptSchema,
  workRequestSchema,
} from './contracts';
import {
  alice,
  assess,
  asset,
  fixture,
  iso,
  setupCriticalityFixture,
} from './criticality.fixtures';

setupCriticalityFixture();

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
