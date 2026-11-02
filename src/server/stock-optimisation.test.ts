// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendFixture } from '@/test/backend-fixtures';
import { DEMAND_PERIODS, stockPolicy } from '@/lib/stock-optimisation';
import { ApiError } from './errors';
import {
  optimisationApplySchema,
  optimisationFiltersSchema,
  orderSchema,
  type PartInput,
} from './contracts';
import {
  applyStockOptimisation,
  bookPart,
  createOrder,
  createPart,
  createPurchaseOrder,
  draftReorderPurchase,
  getPart,
  moveStock,
  OPTIMISATION_RATE,
  patchPart,
  patchPurchaseOrder,
  stockOptimisation,
  type PartOptimisation,
  type StockOptimisation,
} from './operations';

const DAY = 86400000;
const WEEK = 7 * DAY;
const MONTH = DEMAND_PERIODS.month.days * DAY;

let fixture: Awaited<ReturnType<typeof backendFixture>>;
beforeEach(async () => {
  fixture = await backendFixture();
});
afterEach(() => fixture.db.close());

/** A part registered `periods` whole months (or weeks) before now, with stock to issue. */
function part(
  input: Partial<PartInput> & { sku: string },
  periods = 12,
  length = MONTH,
  userId = fixture.alice.id
) {
  return createPart(
    fixture.db,
    userId,
    {
      name: 'Part ' + input.sku,
      unit: 'each',
      unitCost: 10,
      initialQuantity: 10000,
      reorderPoint: 0,
      reorderQuantity: 0,
      location: '',
      ...input,
    },
    fixture.now() - periods * length - DAY
  );
}
/** Issue to a new work order inside period `period` (0 is the latest) before now. */
function issue(
  partId: string,
  quantity: number,
  period: number,
  length = MONTH,
  userId = fixture.alice.id
) {
  const at = fixture.now() - period * length - DAY;
  const order = createOrder(
    fixture.db,
    userId,
    orderSchema.parse({ title: 'Repair' }),
    at
  );
  bookPart(
    fixture.db,
    userId,
    order.id,
    { partId, quantity, kind: 'issue', note: '' },
    at
  );
  return order.id;
}
/** Demand per period, oldest first, issued one work order per period with demand. */
function history(partId: string, demand: number[], length = MONTH) {
  demand.forEach((quantity, index) => {
    if (quantity > 0)
      issue(partId, quantity, demand.length - 1 - index, length);
  });
}
const analyse = (query: Record<string, unknown> = {}, userId?: string) =>
  stockOptimisation(
    fixture.db,
    userId ?? fixture.alice.id,
    optimisationFiltersSchema.parse({ limit: 100, ...query }),
    fixture.now()
  );
const item = (report: { items: PartOptimisation[] }, sku: string) =>
  report.items.find((entry) => entry.sku === sku)!;

const slow = [1, 0, 2, 1, 0, 1, 1, 0, 2, 1, 0, 1];

describe('stock optimisation', () => {
  it('recommends a Poisson reorder point and an EOQ for a slow mover', () => {
    const bearing = part({ sku: 'BRG-6204', unitCost: 40, reorderPoint: 1 });
    history(bearing.id, slow);
    const report = analyse({ leadTimeDays: 30 });
    expect(report.parameters).toEqual({
      period: 'month',
      periods: 12,
      until: '2026-10-28T00:00:00.000Z',
      leadTimeDays: 30,
      serviceLevel: 0.95,
      orderingCost: 50,
      holdingRate: 0.25,
    });
    expect(report.window).toEqual({
      since: new Date(fixture.now() - 12 * MONTH).toISOString(),
      until: '2026-10-28T00:00:00.000Z',
      periodDays: 30.4375,
    });
    const result = item(report, 'BRG-6204');
    const policy = stockPolicy({
      demand: slow,
      periodDays: 30.4375,
      leadTimeDays: 30,
      serviceLevel: 0.95,
      wholeUnits: true,
      orderingCost: 50,
      holdingCost: 10,
    });
    expect(result).toMatchObject({
      rank: 1,
      abc: 'A',
      xyz: 'Y',
      status: 'recommended',
      note: null,
      demand: {
        periods: 12,
        values: slow,
        mean: 0.833333,
        annual: 10,
        annualUsageValue: 400,
        wholeUnits: true,
      },
      leadTimeDemand: { model: 'poisson', mean: 0.821355 },
      current: { reorderPoint: 1, reorderQuantity: 0, reorderNeeded: false },
      recommended: {
        reorderPoint: policy.reorderPoint,
        reorderQuantity: policy.orderQuantity,
        reorderNeeded: false,
        suggestedOrderQuantity: 0,
      },
      changes: true,
    });
    // Mean lead-time demand 0.82: P(N <= 2) = 0.949 falls just short of 95%, so 3.
    expect(result.recommended!.reorderPoint).toBe(3);
    // Ten a year at 50 an order and 0.25 · 40 a unit-year: √(2 · 10 · 50 / 10) = 10.
    expect(result.recommended!.reorderQuantity).toBe(10);
    expect(result.current.serviceLevel).toBeCloseTo(0.8011, 4);
    expect(result.recommended!.serviceLevel).toBeGreaterThanOrEqual(0.95);
  });

  it('counts net use per work order, dated by its first issue', () => {
    const seal = part({ sku: 'SEAL-1', reorderPoint: 4 });
    // 5 issued and 2 returned to the same order a month later: 3 in period 3.
    const order = issue(seal.id, 5, 3);
    bookPart(
      fixture.db,
      fixture.alice.id,
      order,
      { partId: seal.id, quantity: 2, kind: 'return', note: '' },
      fixture.now() - 2 * MONTH - DAY
    );
    // Issued before the window and returned inside it: neither counts.
    const early = issue(seal.id, 4, 13);
    bookPart(
      fixture.db,
      fixture.alice.id,
      early,
      { partId: seal.id, quantity: 4, kind: 'return', note: '' },
      fixture.now() - 5 * MONTH
    );
    // Counts and receipts are not demand.
    moveStock(
      fixture.db,
      fixture.alice.id,
      seal.id,
      { kind: 'adjust', quantity: -7, note: 'Count' },
      fixture.now() - 4 * MONTH
    );
    issue(seal.id, 1.4, 0);
    issue(seal.id, 0.1, 0);
    issue(seal.id, 0.2, 1);
    issue(seal.id, 0.1, 1);
    const result = item(analyse(), 'SEAL-1');
    // 0.2 + 0.1 is reported as 0.3, not 0.30000000000000004.
    expect(result.demand.values).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0.3, 1.5,
    ]);
    expect(result.demand.wholeUnits).toBe(false);
    expect(result.leadTimeDemand!.model).toBe('normal');
  });

  it('places movements on a period boundary in the earlier period', () => {
    const filter = part({ sku: 'FLT-1' }, 8, WEEK);
    for (const at of [fixture.now() - 2 * WEEK, fixture.now()])
      bookPart(
        fixture.db,
        fixture.alice.id,
        createOrder(
          fixture.db,
          fixture.alice.id,
          orderSchema.parse({ title: 'Boundary' }),
          at
        ).id,
        { partId: filter.id, quantity: 2, kind: 'issue', note: '' },
        at
      );
    const result = item(analyse({ period: 'week', periods: 8 }), 'FLT-1');
    // (now - 3 weeks, now - 2 weeks] is period 2; (now - 1 week, now] is period 0.
    expect(result.demand.values).toEqual([0, 0, 0, 0, 0, 2, 0, 2]);
  });

  it('starts a part history at its creation and needs six whole periods', () => {
    const fresh = part({ sku: 'NEW-1' }, 3);
    history(fresh.id, [2, 3, 1]);
    const established = part({ sku: 'OLD-1' }, 8);
    history(established.id, [4, 5, 3, 6, 4, 5, 4, 5]);
    const report = analyse();
    expect(item(report, 'NEW-1')).toMatchObject({
      status: 'short-history',
      xyz: null,
      recommended: null,
      leadTimeDemand: null,
      changes: false,
      demand: { periods: 3, values: [2, 3, 1] },
      note: 'NEW-1 has 3 whole months of history since it was created; a recommendation needs at least 6.',
    });
    // Eight months, not twelve with four empty ones before the part existed.
    expect(item(report, 'OLD-1').demand).toMatchObject({
      periods: 8,
      mean: 4.5,
    });
    expect(item(report, 'OLD-1').status).toBe('recommended');
  });

  it('flags parts without demand and leaves their settings alone', () => {
    part({ sku: 'SPARE-1', reorderPoint: 1, reorderQuantity: 1 });
    expect(item(analyse(), 'SPARE-1')).toMatchObject({
      status: 'no-demand',
      abc: 'C',
      xyz: null,
      recommended: null,
      current: { reorderPoint: 1, serviceLevel: null },
      note: 'SPARE-1 had no demand in the 12 months analysed. Keep its settings if it is an insurance spare, or review whether it is still needed.',
    });
  });

  it('ranks parts by annual usage value into ABC and XYZ classes', () => {
    const valuable = part({ sku: 'MOTOR', unitCost: 800 });
    history(valuable.id, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const middle = part({ sku: 'BELT', unitCost: 25 });
    history(middle.id, [4, 0, 6, 2, 0, 8, 3, 0, 5, 2, 9, 1]);
    const cheap = part({ sku: 'FUSE', unitCost: 0.5 });
    history(cheap.id, [0, 0, 0, 0, 0, 40, 0, 0, 0, 0, 0, 0]);
    part({ sku: 'IDLE' });
    const report = analyse();
    expect(
      report.items.map((entry) => [entry.sku, entry.abc, entry.xyz])
    ).toEqual([
      ['MOTOR', 'A', 'X'],
      ['BELT', 'B', 'Y'],
      ['FUSE', 'C', 'Z'],
      ['IDLE', 'C', null],
    ]);
    expect(report.items.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
    expect(report.summary).toMatchObject({
      parts: 4,
      recommended: 3,
      noDemand: 1,
      shortHistory: 0,
      // 12 a year at 800, 40 at 25 and 40 at 0.5: 90.4%, 9.4% and 0.2%.
      annualUsageValue: 10620,
      classes: {
        A: { parts: 1, annualUsageValue: 9600 },
        B: { parts: 1, annualUsageValue: 1000 },
        C: { parts: 2, annualUsageValue: 20 },
      },
    });
    expect(report.summary.matrix).toMatchObject({ AX: 1, BY: 1, CZ: 1 });
    expect(analyse({ abc: 'C' }).items.map((entry) => entry.sku)).toEqual([
      'FUSE',
      'IDLE',
    ]);
    expect(analyse({ xyz: 'Y' }).items.map((entry) => entry.sku)).toEqual([
      'BELT',
    ]);
    const page = analyse({ limit: 2, offset: 1 });
    expect(page.items.map((entry) => entry.sku)).toEqual(['BELT', 'FUSE']);
    expect(page).toMatchObject({ total: 4, limit: 2, offset: 1 });
  });

  it('compares current and recommended settings under the reorder rule', () => {
    const pump = part({
      sku: 'PUMP-SEAL',
      reorderPoint: 30,
      reorderQuantity: 20,
      initialQuantity: 0,
    });
    moveStock(
      fixture.db,
      fixture.alice.id,
      pump.id,
      { kind: 'receive', quantity: 130, note: '' },
      fixture.now() - 11 * WEEK
    );
    // Weekly demand around 12, so 24 over the two-week lead time; 10 left on hand.
    history(pump.id, [10, 14, 12, 11, 13, 12, 15, 9, 12, 12], WEEK);
    // 15 more on order: a position of 25, below the current reorder point of 30.
    const placed = createPurchaseOrder(fixture.db, fixture.alice.id, {
      supplier: 'Acme',
      supplierReference: '',
      supplierEmail: null,
      expectedAt: null,
      note: '',
      lines: [{ partId: pump.id, quantity: 15 }],
    });
    patchPurchaseOrder(fixture.db, fixture.alice.id, placed.id, {
      status: 'ordered',
      version: placed.version,
    });
    // Without a reorder point the part is never reordered, though only 5 are left.
    const unmanaged = part({ sku: 'UNMANAGED', initialQuantity: 245 });
    history(unmanaged.id, [20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20]);
    const report = analyse({ period: 'week', periods: 10, leadTimeDays: 14 });
    const result = item(report, 'PUMP-SEAL');
    expect(result).toMatchObject({
      onHand: 10,
      onOrder: 15,
      leadTimeDemand: { model: 'normal', mean: 24 },
      current: { reorderPoint: 30, reorderQuantity: 20, reorderNeeded: true },
    });
    const recommended = result.recommended!;
    // σ = √(28/9) = 1.764 a week: 24 + 1.645 · 1.764 · √2 = 28.10, rounded up to 29.
    expect(recommended.reorderPoint).toBe(29);
    expect(recommended.safetyStock).toBe(5);
    // 626 a year at 50 an order and 2.50 a unit-year: √(2 · 626.1 · 50 / 2.5) = 158.
    expect(recommended.reorderQuantity).toBe(158);
    // 29 is still above the position of 25, so the part needs ordering, and the
    // suggestion lifts the position above 29 in whole reorder quantities.
    expect(recommended).toMatchObject({
      reorderNeeded: true,
      suggestedOrderQuantity: 158,
    });
    // Φ((30 - 24) / 2.494) = 0.992.
    expect(result.current.serviceLevel).toBeCloseTo(0.9919, 4);
    // No reorder point means reordering is off: not rated, and applying turns it on.
    expect(item(report, 'UNMANAGED')).toMatchObject({
      current: { serviceLevel: null, reorderNeeded: false },
      recommended: { reorderNeeded: true },
    });
    expect(report.summary.reorderNeeded).toEqual({
      current: 1,
      recommended: 2,
    });
    expect(
      analyse({ changed: 'false', period: 'week', periods: 10 }).items
    ).toEqual([]);
  });

  it('leaves the order quantity open for parts without a unit cost', () => {
    const rag = part({ sku: 'RAG', unitCost: 0, reorderQuantity: 50 });
    history(rag.id, [30, 25, 35, 30, 28, 32, 30, 31, 29, 30, 30, 30]);
    const result = item(analyse(), 'RAG');
    expect(result.recommended!.reorderQuantity).toBeNull();
    expect(result.demand.annualUsageValue).toBe(0);
    expect(result.recommended!.suggestedOrderQuantity).toBe(0);
  });

  it('ends the window at until and refuses one in the future', () => {
    const belt = part({ sku: 'BELT' });
    history(belt.id, [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
    const earlier = new Date(fixture.now() - 2 * MONTH).toISOString();
    const result = item(analyse({ until: earlier, periods: 6 }), 'BELT');
    // The part existed for ten whole months by then; six are analysed.
    expect(result.demand).toMatchObject({
      periods: 6,
      values: [3, 3, 3, 3, 3, 3],
    });
    expect(() =>
      analyse({ until: new Date(fixture.now() + 600000).toISOString() })
    ).toThrow(ApiError);
    expect(() =>
      optimisationFiltersSchema.parse({ period: 'month', periods: 37 })
    ).toThrow();
    expect(optimisationFiltersSchema.parse({ period: 'week' }).periods).toBe(
      52
    );
  });

  it('analyses only the active parts of the account', () => {
    const own = part({ sku: 'OWN' });
    history(own.id, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const retired = part({ sku: 'RETIRED' });
    patchPart(fixture.db, fixture.alice.id, retired.id, {
      active: false,
      version: retired.version,
    });
    const foreign = part({ sku: 'FOREIGN' }, 12, MONTH, fixture.bob.id);
    issue(foreign.id, 5, 1, MONTH, fixture.bob.id);
    expect(analyse().items.map((entry) => entry.sku)).toEqual(['OWN']);
    expect(
      analyse({}, fixture.bob.id).items.map((entry) => [
        entry.sku,
        entry.demand.values.at(-2),
      ])
    ).toEqual([['FOREIGN', 5]]);
  });
});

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

describe('the stock optimisation API', () => {
  const PASSWORD = 'Test-only-password-2026';
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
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
  /** A steadily used belt; returns the request that applies its recommendation. */
  async function belt() {
    const created = part({ sku: 'BELT', reorderPoint: 5 });
    history(created.id, [20, 22, 18, 21, 19, 20, 23, 17, 20, 21, 19, 20]);
    const report = await data(alice()('/inventory/optimisation'));
    const entry = report.items[0];
    return {
      id: created.id,
      report,
      body: {
        parameters: report.parameters,
        parts: [{ partId: entry.partId, version: entry.version }],
      },
    };
  }
  const path = '/inventory/optimisation';

  it('analyses with defaults and applies the reviewed recommendation', async () => {
    const { id, report, body } = await belt();
    expect(report).toMatchObject({
      parameters: {
        period: 'month',
        periods: 12,
        leadTimeDays: 14,
        serviceLevel: 0.95,
      },
      summary: { parts: 1, recommended: 1, changes: 1 },
      total: 1,
      limit: 50,
      offset: 0,
    });
    const weekly = await data(
      alice()(
        path +
          '?period=week&periods=26&leadTimeDays=21&serviceLevel=0.99&orderingCost=120&holdingRate=0.3&abc=A&changed=true&limit=10'
      )
    );
    expect(weekly.parameters).toMatchObject({
      period: 'week',
      periods: 26,
      leadTimeDays: 21,
      serviceLevel: 0.99,
      orderingCost: 120,
      holdingRate: 0.3,
    });
    const applied = await data(alice()(path + '/apply', body));
    expect(applied.changed[0].part).toMatchObject({
      id,
      reorderPoint: report.items[0].recommended.reorderPoint,
      reorderQuantity: report.items[0].recommended.reorderQuantity,
    });
    // The same review applied again carries a stale version.
    await refused(alice()(path + '/apply', body), 409, 'VERSION_CONFLICT');
  });

  it('validates the query and the body', async () => {
    const { body } = await belt();
    for (const query of [
      '?serviceLevel=0.5',
      '?serviceLevel=1',
      '?period=day',
      '?period=month&periods=37',
      '?periods=5',
      '?leadTimeDays=0',
      '?leadTimeDays=1.5',
      '?orderingCost=0',
      '?holdingRate=2',
      '?xyz=W',
      '?limit=101',
      '?part=BELT',
    ])
      await refused(alice()(path + query), 400, 'VALIDATION_ERROR');
    await refused(
      alice()(
        path + '?until=' + new Date(fixture.now() + 600000).toISOString()
      ),
      400,
      'INVALID_DATE_RANGE'
    );
    await refused(
      alice()(path + '/apply', { ...body, settings: ['reorderPoint', 'x'] }),
      400,
      'VALIDATION_ERROR'
    );
    await refused(
      alice()(path + '/apply', {
        parameters: body.parameters,
        parts: Array.from({ length: 201 }, (_, index) => ({
          partId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          version: 1,
        })),
      }),
      400,
      'VALIDATION_ERROR'
    );
  });

  it('keeps accounts apart', async () => {
    const { body } = await belt();
    expect((await data(bob()(path))).items).toEqual([]);
    await refused(bob()(path + '/apply', body), 404, 'NOT_FOUND');
  });

  it('reads with inventory:read and applies only with inventory:write', async () => {
    const { body } = await belt();
    const reader = withToken(await token(['inventory:read']));
    expect((await data(reader(path))).items).toHaveLength(1);
    await refused(reader(path + '/apply', body), 403, 'INSUFFICIENT_SCOPE');
    const writer = withToken(await token(['inventory:write']));
    await refused(writer(path), 403, 'INSUFFICIENT_SCOPE');
    expect((await data(writer(path + '/apply', body))).changed).toHaveLength(1);
  });

  it('budgets analyses per workspace, but not applies', async () => {
    const { body } = await belt();
    // belt() analysed once; run the rest of the minute's budget directly.
    for (let index = 1; index < OPTIMISATION_RATE.maximum; index += 1)
      analyse();
    const limited = await alice()(path);
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await data(alice()(path + '/apply', body))).changed).toHaveLength(
      1
    );
    // Another workspace has its own budget, and the next minute a new one.
    expect((await data(bob()(path))).summary.parts).toBe(0);
    fixture.advance(60000);
    expect((await data(alice()(path))).summary.parts).toBe(1);
  });

  it('lets viewers read and technicians apply, attributed to the member', async () => {
    const { body } = await belt();
    await join('viewer');
    expect((await data(bob()(path))).items[0].sku).toBe('BELT');
    await refused(bob()(path + '/apply', body), 403, 'ROLE_FORBIDDEN');
    fixture.db
      .prepare('UPDATE workspace_members SET role = ? WHERE user_id = ?')
      .run('technician', fixture.bob.id);
    await data(bob()(path + '/apply', body));
    const audit = (await data(alice()('/audit?limit=10'))).items;
    expect(
      audit.find(
        (entry: { event: string }) =>
          entry.event === 'inventory.optimisation_applied'
      )
    ).toMatchObject({ actorId: fixture.bob.id, actorName: 'bob' });
  });
});
