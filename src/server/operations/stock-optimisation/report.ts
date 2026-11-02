import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { abcClasses, DEMAND_PERIODS } from '@/lib/stock-optimisation';
import { audit } from '../../audit';
import type { optimisationApplySchema } from '../../contracts';
import { transaction } from '../../database';
import { ApiError } from '../../errors';
import { consumeLimits } from '../../rate-limit';
import { activeParts, announceReorder, getPart, writePart } from '../inventory';
import {
  analysePart,
  demandHistory,
  type Filters,
  optimisationWindow,
  round,
  summarise,
} from './analysis';
import type {
  AppliedOptimisation,
  OptimisationParameters,
  StockOptimisation,
} from './types';

/**
 * At the account limits an analysis reads 200,000 ledger movements and classes 5,000
 * parts, about half a second, so each caller (an API token, or a signed-in person in any
 * workspace) runs at most 20 a minute, apart from the API's per-request limit. Nothing is
 * stored, so callers never share a budget. Applying reads only the chosen parts and is not
 * counted.
 */
export const OPTIMISATION_RATE = { maximum: 20, windowMs: 60000 };

export function stockOptimisation(
  db: DatabaseSync,
  userId: string,
  caller: string,
  filters: Filters,
  now = Date.now()
): StockOptimisation {
  const window = optimisationWindow(filters, now);
  consumeLimits(
    db,
    caller,
    [{ scope: 'stock-optimisation', ...OPTIMISATION_RATE }],
    now
  );
  const parameters: OptimisationParameters = {
    period: filters.period,
    periods: filters.periods,
    until: new Date(window.until).toISOString(),
    leadTimeDays: filters.leadTimeDays,
    serviceLevel: filters.serviceLevel,
    orderingCost: filters.orderingCost,
    holdingRate: filters.holdingRate,
  };
  const histories = demandHistory(db, userId, window);
  const analysed = activeParts(db, userId)
    .map((part) =>
      analysePart(part, histories.get(part.id), parameters, window)
    )
    .sort((a, b) => b.demand.annualUsageValue - a.demand.annualUsageValue);
  const classes = abcClasses(
    analysed.map((item) => item.demand.annualUsageValue)
  );
  const items = analysed.map((item, index) => ({
    ...item,
    rank: index + 1,
    abc: classes[index],
  }));
  const chosen = items.filter(
    (item) =>
      (!filters.abc || item.abc === filters.abc) &&
      (!filters.xyz || item.xyz === filters.xyz) &&
      (!filters.changed || item.changes === (filters.changed === 'true'))
  );
  return {
    parameters,
    window: {
      since: new Date(window.since).toISOString(),
      until: parameters.until,
      periodDays: DEMAND_PERIODS[filters.period].days,
    },
    summary: summarise(items),
    // Only the page's series are rounded: up to 5,000 parts of 156 periods each would
    // take longer to round than to analyse.
    items: chosen
      .slice(filters.offset, filters.offset + filters.limit)
      .map((item) => ({
        ...item,
        demand: { ...item.demand, values: item.demand.values.map(round) },
      })),
    total: chosen.length,
    limit: filters.limit,
    offset: filters.offset,
  };
}

/**
 * Write the recommendations of a reviewed analysis to the chosen parts in one
 * transaction, all or nothing. The client sends back the report's parameters and each
 * recommendation is worked out again from them. A part's version moves with every stock
 * movement and every change to its settings, so a part still at the version the analysis
 * read has the same history and gets the same recommendation; any other version is
 * refused. Only the chosen settings are written, and a part without a unit cost keeps
 * its reorder quantity. Each change is audited as part.updated with source optimisation,
 * and a part that the new settings make need ordering is announced as
 * part.reorder_needed, so it reaches the reorder suggestions, purchase-order drafts and
 * webhooks like any other.
 */
export function applyStockOptimisation(
  db: DatabaseSync,
  userId: string,
  input: z.infer<typeof optimisationApplySchema>,
  now = Date.now()
): AppliedOptimisation {
  const { parameters, settings } = input;
  const window = optimisationWindow(parameters, now);
  return transaction(db, () => {
    const changed: AppliedOptimisation['changed'] = [];
    const unchanged: AppliedOptimisation['unchanged'] = [];
    for (const chosen of input.parts) {
      const before = getPart(db, userId, chosen.partId);
      if (before.version !== chosen.version)
        throw new ApiError(
          409,
          'VERSION_CONFLICT',
          `${before.sku} changed after the analysis. Analyse again before applying.`
        );
      if (!before.active)
        throw new ApiError(
          409,
          'PART_INACTIVE',
          `Reactivate ${before.sku} before applying a recommendation to it.`
        );
      const { recommended, note } = analysePart(
        before,
        demandHistory(db, userId, window, before.id).get(before.id),
        parameters,
        window
      );
      if (!recommended) throw new ApiError(409, 'NO_RECOMMENDATION', note!);
      const next = {
        reorderPoint: settings.includes('reorderPoint')
          ? recommended.reorderPoint
          : before.reorderPoint,
        reorderQuantity: settings.includes('reorderQuantity')
          ? (recommended.reorderQuantity ?? before.reorderQuantity)
          : before.reorderQuantity,
      };
      if (
        next.reorderPoint === before.reorderPoint &&
        next.reorderQuantity === before.reorderQuantity
      ) {
        unchanged.push({ partId: before.id, sku: before.sku });
        continue;
      }
      writePart(db, userId, before, { ...before, ...next }, now, {
        source: 'optimisation',
      });
      announceReorder(db, userId, before, now);
      changed.push({
        previous: {
          reorderPoint: before.reorderPoint,
          reorderQuantity: before.reorderQuantity,
        },
        part: getPart(db, userId, before.id),
      });
    }
    if (changed.length)
      audit(
        db,
        userId,
        'inventory.optimisation_applied',
        null,
        { changed: changed.length, unchanged: unchanged.length, ...parameters },
        now
      );
    return {
      changed,
      unchanged,
      reorderNeeded: changed.filter((entry) => entry.part.reorderNeeded).length,
    };
  });
}
