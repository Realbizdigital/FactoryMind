// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { assessRisk } from '@/lib/criticality';
import { runAsActor } from './audit';
import {
  assetHierarchy,
  criticalityReport,
  getAsset,
  listAssets,
} from './operations';
import { criticalityAssessmentSchema } from './contracts';
import {
  alice,
  assess,
  asset,
  code,
  events,
  fixture,
  iso,
  scores,
  setupCriticalityFixture,
} from './criticality.fixtures';

setupCriticalityFixture();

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
