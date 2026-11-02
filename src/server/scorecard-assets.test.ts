// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { reliabilityReport, SCORECARD_COST_ASSETS } from './operations';
import {
  AFTER_OCTOBER,
  asset,
  facts,
  fixture,
  labor,
  metric,
  october,
  order,
  setupScorecardFixture,
  t,
} from './scorecard.fixtures';

setupScorecardFixture();

describe('equipment reliability', () => {
  it('matches the reliability report for repair time and failure interval', () => {
    const pump = asset('Pump');
    order({
      assetId: pump,
      createdAt: t('10-03T00:00'),
      startedAt: t('10-03T02:00'),
      completedAt: t('10-03T06:00'),
    });
    order({ assetId: pump, createdAt: t('10-20T00:00') });
    order({
      assetId: pump,
      createdAt: t('09-10T00:00'),
      startedAt: t('09-10T01:00'),
      completedAt: t('09-10T03:00'),
    });
    const card = october();
    const report = reliabilityReport(
      fixture.db,
      fixture.alice.id,
      { since: card.current.since, until: card.current.until },
      AFTER_OCTOBER
    );
    expect(metric(card, 'mttr')).toMatchObject({
      value: report.corrective.mttrHours,
      previous: 2,
      trend: 'up',
      improving: false,
      status: 'off-target',
    });
    expect(metric(card, 'mttr').value).toBe(4);
    expect(metric(card, 'mtbf')).toMatchObject({
      value: report.corrective.mtbfHours,
      previous: 720,
      status: 'off-target',
    });
    expect(facts(card, 'mtbf')).toEqual({
      failures: 2,
      availabilityPercent: report.corrective.availabilityPercent,
    });
  });

  it('measures OEE from production runs started in the period', () => {
    const line = asset('Line');
    fixture.db
      .prepare(
        "INSERT INTO production_runs (id, user_id, asset_id, started_at, ended_at, planned_minutes, downtime_minutes, ideal_cycle_seconds, total_count, good_count, downtime_json, notes, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 480, 60, 30, 700, 665, '[]', '', 1, ?, ?)"
      )
      .run(
        randomUUID(),
        fixture.alice.id,
        line,
        t('10-08T06:00'),
        t('10-08T14:00'),
        t('10-08T14:00'),
        t('10-08T14:00')
      );
    const card = october();
    expect(metric(card, 'oee')).toMatchObject({
      value: 69.27,
      previous: null,
      status: 'watch',
      note: null,
    });
    expect(facts(card, 'oee')).toEqual({
      runs: 1,
      availabilityPercent: 87.5,
      performancePercent: 83.33,
      qualityPercent: 95,
    });
    expect(metric(card, 'oee').facts[0].previous).toBe(0);
  });
});

describe('cost and stores', () => {
  function part(input: {
    sku: string;
    unitCost: number;
    reorderPoint: number;
    onHand: number;
    createdAt?: string;
  }) {
    const id = randomUUID();
    const createdAt = input.createdAt ?? t('08-01T00:00');
    fixture.db
      .prepare(
        "INSERT INTO parts (id, user_id, sku, name, unit, unit_cost, on_hand, reorder_point, reorder_quantity, location, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'pcs', ?, ?, ?, 0, '', 1, 1, ?, ?)"
      )
      .run(
        id,
        fixture.alice.id,
        input.sku,
        input.sku,
        input.unitCost,
        input.onHand,
        input.reorderPoint,
        createdAt,
        createdAt
      );
    return id;
  }
  function move(
    partId: string,
    kind: 'receive' | 'issue',
    quantity: number,
    unitCost: number,
    balanceAfter: number,
    createdAt: string,
    workOrderId: string | null = null
  ) {
    fixture.db
      .prepare(
        "INSERT INTO part_transactions (id, user_id, part_id, work_order_id, kind, quantity, unit_cost, balance_after, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)"
      )
      .run(
        randomUUID(),
        fixture.alice.id,
        partId,
        workOrderId,
        kind,
        quantity,
        unitCost,
        balanceAfter,
        createdAt
      );
  }

  it('totals cost by maintenance type and asset for both periods', () => {
    const pump = asset('Pump');
    const repair = order({ assetId: pump, createdAt: t('10-01T00:00') });
    const bearing = part({
      sku: 'B-1',
      unitCost: 10,
      reorderPoint: 0,
      onHand: 8,
    });
    move(bearing, 'receive', 10, 10, 10, t('08-01T00:00'));
    move(bearing, 'issue', -2, 10, 8, t('10-02T00:00'), repair);
    labor(repair, t('10-02T00:00'), 1.5, 40);
    labor(
      order({ type: 'preventive', createdAt: t('09-01T00:00') }),
      t('09-05T00:00'),
      2
    );
    labor(
      order({ type: null, createdAt: t('09-01T00:00') }),
      t('09-06T00:00'),
      2
    );
    const card = october();
    expect(metric(card, 'maintenanceCost')).toMatchObject({
      value: 80,
      previous: 200,
      change: -120,
      trend: 'down',
      improving: null,
      status: 'off-target',
    });
    expect(facts(card, 'maintenanceCost')).toEqual({
      partsCost: 20,
      laborCost: 60,
      laborHours: 1.5,
    });
    expect(card.costs).toEqual({
      byType: [
        { maintenanceType: 'corrective', current: 80, previous: 0 },
        // Equal costs are listed by name.
        { maintenanceType: 'preventive', current: 0, previous: 100 },
        { maintenanceType: 'unclassified', current: 0, previous: 100 },
      ],
      byAsset: [
        { assetId: pump, name: 'Pump', current: 80, previous: 0 },
        { assetId: null, name: 'No specific asset', current: 0, previous: 200 },
      ],
      assets: 2,
    });
  });

  it(`lists the ${SCORECARD_COST_ASSETS} costliest assets and counts the rest`, () => {
    for (let index = 0; index < SCORECARD_COST_ASSETS + 2; index++)
      labor(
        order({
          assetId: asset(`Asset ${index}`),
          createdAt: t('10-01T00:00'),
        }),
        t('10-02T00:00'),
        index + 1
      );
    const card = october();
    expect(card.costs.assets).toBe(SCORECARD_COST_ASSETS + 2);
    expect(card.costs.byAsset).toHaveLength(SCORECARD_COST_ASSETS);
    expect(card.costs.byAsset[0]).toMatchObject({
      name: 'Asset 11',
      current: 600,
    });
  });

  it('values stock, turns and stock-outs from the stock ledger', () => {
    const job = order({ createdAt: t('10-01T00:00') });
    // Emptied by an issue in October, then restocked.
    const bearing = part({ sku: 'A', unitCost: 5, reorderPoint: 2, onHand: 8 });
    move(bearing, 'receive', 10, 5, 10, t('08-01T00:00'));
    move(bearing, 'issue', -4, 5, 6, t('10-05T00:00'), job);
    move(bearing, 'issue', -6, 5, 0, t('10-20T00:00'), job);
    move(bearing, 'receive', 8, 5, 8, t('10-25T00:00'));
    // Stocked but never received: out all along.
    part({ sku: 'B', unitCost: 3, reorderPoint: 1, onHand: 0 });
    // Not stocked (no reorder point), but its value counts.
    const grease = part({
      sku: 'C',
      unitCost: 1,
      reorderPoint: 0,
      onHand: 100,
    });
    move(grease, 'receive', 100, 1, 100, t('08-01T00:00'));
    const filter = part({ sku: 'E', unitCost: 2, reorderPoint: 1, onHand: 5 });
    move(filter, 'receive', 5, 2, 5, t('08-01T00:00'));
    // Added after October.
    part({
      sku: 'D',
      unitCost: 1,
      reorderPoint: 1,
      onHand: 0,
      createdAt: t('11-01T00:00'),
    });
    const card = october();
    expect(metric(card, 'inventoryValue')).toMatchObject({
      value: 150,
      previous: 160,
      status: 'on-target',
    });
    expect(facts(card, 'inventoryValue')).toEqual({ partsInStock: 3 });
    // 50 issued in 31 days is 589.11 a year, over an average stock of 155.
    expect(metric(card, 'inventoryTurns')).toMatchObject({
      value: 3.8,
      previous: 0,
      status: 'on-target',
    });
    expect(facts(card, 'inventoryTurns')).toEqual({
      issuedValue: 50,
      averageValue: 155,
    });
    expect(metric(card, 'stockOuts')).toMatchObject({
      value: 66.67,
      previous: 33.33,
      status: 'off-target',
    });
    expect(facts(card, 'stockOuts')).toEqual({ partsOut: 2, stockedParts: 3 });
  });

  it('takes the later of two movements made in the same millisecond', () => {
    const seal = part({ sku: 'S', unitCost: 4, reorderPoint: 0, onHand: 2 });
    move(seal, 'receive', 5, 4, 5, t('10-10T12:00'));
    move(seal, 'issue', -3, 4, 2, t('10-10T12:00'));
    expect(metric(october(), 'inventoryValue').value).toBe(8);
  });
});
