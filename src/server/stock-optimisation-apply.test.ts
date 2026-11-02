// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ApiError } from './errors';
import { optimisationApplySchema } from './contracts';
import {
  applyStockOptimisation,
  draftReorderPurchase,
  getPart,
  patchPart,
  type StockOptimisation,
} from './operations';
import {
  analyse,
  fixture,
  history,
  issue,
  item,
  part,
  setupStockOptimisationFixture,
  slow,
} from './stock-optimisation.fixtures';

setupStockOptimisationFixture();

describe('applying stock optimisation', () => {
  /** Apply the report's recommendations to the parts with these SKUs. */
  const apply = (
    report: StockOptimisation,
    skus: string[],
    extra: Record<string, unknown> = {},
    userId = fixture.alice.id
  ) =>
    applyStockOptimisation(
      fixture.db,
      userId,
      optimisationApplySchema.parse({
        parameters: report.parameters,
        parts: skus.map((sku) => ({
          partId: item(report, sku).partId,
          version: item(report, sku).version,
        })),
        ...extra,
      }),
      fixture.now()
    );
  const events = () =>
    fixture.db
      .prepare(
        'SELECT event, resource_id, metadata_json FROM audit_events WHERE user_id = ? ORDER BY seq'
      )
      .all(fixture.alice.id)
      .map((row) => ({
        event: String(row.event),
        resourceId: row.resource_id,
        metadata: JSON.parse(String(row.metadata_json)),
      }));
  function refused(work: () => unknown) {
    try {
      work();
    } catch (error) {
      if (error instanceof ApiError) return error;
      throw error;
    }
    throw new Error('Expected the apply to be refused.');
  }
  const steady = [20, 22, 18, 21, 19, 20, 23, 17, 20, 21, 19, 20];

  it('writes the reviewed recommendations and audits each change', () => {
    const belt = part({ sku: 'BELT', reorderPoint: 5, reorderQuantity: 10 });
    history(belt.id, steady);
    const bearing = part({ sku: 'BRG', unitCost: 40, reorderPoint: 1 });
    history(bearing.id, slow);
    const report = analyse({ leadTimeDays: 30 });
    const before = events().length;
    const result = apply(report, ['BELT', 'BRG']);
    expect(result.unchanged).toEqual([]);
    expect(result.reorderNeeded).toBe(0);
    expect(
      result.changed.map((entry) => [entry.part.sku, entry.previous])
    ).toEqual([
      ['BELT', { reorderPoint: 5, reorderQuantity: 10 }],
      ['BRG', { reorderPoint: 1, reorderQuantity: 0 }],
    ]);
    for (const sku of ['BELT', 'BRG']) {
      const stored = getPart(
        fixture.db,
        fixture.alice.id,
        item(report, sku).partId
      );
      expect(stored).toMatchObject({
        reorderPoint: item(report, sku).recommended!.reorderPoint,
        reorderQuantity: item(report, sku).recommended!.reorderQuantity,
        version: item(report, sku).version + 1,
      });
    }
    expect(events().slice(before)).toEqual([
      {
        event: 'part.updated',
        resourceId: belt.id,
        metadata: {
          version: item(report, 'BELT').version + 1,
          revalued: false,
          source: 'optimisation',
        },
      },
      {
        event: 'part.updated',
        resourceId: bearing.id,
        metadata: {
          version: item(report, 'BRG').version + 1,
          revalued: false,
          source: 'optimisation',
        },
      },
      {
        event: 'inventory.optimisation_applied',
        resourceId: null,
        metadata: { changed: 2, unchanged: 0, ...report.parameters },
      },
    ]);
    // Analysed again, the applied parts match their recommendations.
    expect(analyse({ leadTimeDays: 30, changed: 'true' }).items).toEqual([]);
  });

  it('writes only the chosen settings and skips parts already set', () => {
    const belt = part({ sku: 'BELT', reorderPoint: 5, reorderQuantity: 10 });
    history(belt.id, steady);
    const quantityOnly = apply(analyse(), ['BELT'], {
      settings: ['reorderQuantity'],
    });
    const recommended = item(analyse(), 'BELT').recommended!;
    expect(quantityOnly.changed[0].part).toMatchObject({
      reorderPoint: 5,
      reorderQuantity: recommended.reorderQuantity,
    });
    const pointOnly = apply(analyse(), ['BELT'], {
      settings: ['reorderPoint'],
    });
    expect(pointOnly.changed[0].part.reorderPoint).toBe(
      recommended.reorderPoint
    );
    const before = events().length;
    const again = apply(analyse(), ['BELT']);
    expect(again).toEqual({
      changed: [],
      unchanged: [{ partId: belt.id, sku: 'BELT' }],
      reorderNeeded: 0,
    });
    expect(events()).toHaveLength(before);
  });

  it('keeps the reorder quantity of a part without a unit cost', () => {
    const rag = part({ sku: 'RAG', unitCost: 0, reorderQuantity: 50 });
    history(rag.id, steady);
    const [changed] = apply(analyse(), ['RAG']).changed;
    expect(changed.part.reorderQuantity).toBe(50);
    expect(changed.part.reorderPoint).toBeGreaterThan(0);
  });

  it('works the recommendations out again from the parameters sent', () => {
    const belt = part({ sku: 'BELT' });
    history(belt.id, steady);
    const report = analyse();
    const stricter = { ...report.parameters, serviceLevel: 0.999 };
    const [changed] = apply(report, ['BELT'], { parameters: stricter }).changed;
    expect(changed.part.reorderPoint).toBe(
      item(analyse({ serviceLevel: 0.999 }), 'BELT').recommended!.reorderPoint
    );
    expect(changed.part.reorderPoint).toBeGreaterThan(
      item(report, 'BELT').recommended!.reorderPoint
    );
  });

  it('announces parts that now need ordering, which reorder drafts then cover', () => {
    const low = part({ sku: 'LOW', initialQuantity: 245, reorderQuantity: 0 });
    history(low.id, steady);
    const short = part({
      sku: 'SHORT',
      reorderPoint: 20,
      initialQuantity: 247,
    });
    history(short.id, steady);
    const report = analyse();
    expect(item(report, 'SHORT').current.reorderNeeded).toBe(true);
    const before = events().length;
    const result = apply(report, ['LOW', 'SHORT']);
    expect(result.reorderNeeded).toBe(2);
    // SHORT needed ordering already, so only LOW is announced.
    expect(
      events()
        .slice(before)
        .filter((entry) => entry.event === 'part.reorder_needed')
        .map((entry) => entry.resourceId)
    ).toEqual([low.id]);
    const updated = getPart(fixture.db, fixture.alice.id, low.id);
    const draft = draftReorderPurchase(
      fixture.db,
      fixture.alice.id,
      { supplier: 'Acme' },
      fixture.now()
    );
    const line = draft.lines.find((entry) => entry.partId === low.id)!;
    expect(line.quantity).toBe(updated.suggestedOrderQuantity);
    // Whole order quantities that lift stock above the new reorder point.
    expect(line.quantity % updated.reorderQuantity).toBe(0);
    expect(updated.onHand + line.quantity).toBeGreaterThan(
      updated.reorderPoint
    );
  });

  it('refuses parts that changed after the analysis, all or nothing', () => {
    const belt = part({ sku: 'BELT' });
    history(belt.id, steady);
    const seal = part({ sku: 'SEAL' });
    history(seal.id, steady);
    const report = analyse();
    issue(seal.id, 1, 0);
    const error = refused(() => apply(report, ['BELT', 'SEAL']));
    expect(error).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(error.message).toBe(
      'SEAL changed after the analysis. Analyse again before applying.'
    );
    expect(getPart(fixture.db, fixture.alice.id, belt.id).version).toBe(
      item(report, 'BELT').version
    );
  });

  it('refuses parts without a recommendation and inactive parts', () => {
    const fresh = part({ sku: 'NEW' }, 2);
    history(fresh.id, [4, 4]);
    const report = analyse();
    expect(refused(() => apply(report, ['NEW']))).toMatchObject({
      status: 409,
      code: 'NO_RECOMMENDATION',
      message: item(report, 'NEW').note,
    });
    const belt = part({ sku: 'BELT' });
    history(belt.id, steady);
    const inactive = patchPart(fixture.db, fixture.alice.id, belt.id, {
      active: false,
      version: getPart(fixture.db, fixture.alice.id, belt.id).version,
    });
    const error = refused(() =>
      applyStockOptimisation(
        fixture.db,
        fixture.alice.id,
        optimisationApplySchema.parse({
          parameters: report.parameters,
          parts: [{ partId: belt.id, version: inactive.version }],
        }),
        fixture.now()
      )
    );
    expect(error).toMatchObject({ status: 409, code: 'PART_INACTIVE' });
  });

  it('keeps accounts apart and refuses a window ending in the future', () => {
    const belt = part({ sku: 'BELT' });
    history(belt.id, steady);
    const report = analyse();
    expect(
      refused(() => apply(report, ['BELT'], {}, fixture.bob.id))
    ).toMatchObject({
      status: 404,
    });
    const ahead = {
      ...report.parameters,
      until: new Date(fixture.now() + 600000).toISOString(),
    };
    expect(
      refused(() => apply(report, ['BELT'], { parameters: ahead }))
    ).toMatchObject({ status: 400, code: 'INVALID_DATE_RANGE' });
  });

  it('validates what an apply may send', () => {
    const parameters = {
      period: 'month',
      periods: 12,
      until: '2026-10-28T00:00:00.000Z',
      leadTimeDays: 14,
      serviceLevel: 0.95,
      orderingCost: 50,
      holdingRate: 0.25,
    };
    const partId = '00000000-0000-4000-8000-000000000000';
    const valid = { parameters, parts: [{ partId, version: 1 }] };
    expect(optimisationApplySchema.parse(valid).settings).toEqual([
      'reorderPoint',
      'reorderQuantity',
    ]);
    for (const invalid of [
      { ...valid, parameters: { ...parameters, periods: 37 } },
      { ...valid, parameters: { ...parameters, serviceLevel: '0.95' } },
      { ...valid, parameters: { ...parameters, until: undefined } },
      { ...valid, parts: [] },
      {
        ...valid,
        parts: [
          { partId, version: 1 },
          { partId, version: 2 },
        ],
      },
      { ...valid, settings: ['reorderPoint', 'reorderPoint'] },
      { ...valid, settings: [] },
      { ...valid, reorderPoint: 4 },
    ])
      expect(optimisationApplySchema.safeParse(invalid).success).toBe(false);
  });
});
