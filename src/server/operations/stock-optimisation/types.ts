import type {
  AbcClass,
  DemandModel,
  DemandPeriod,
  XyzClass,
} from '@/lib/stock-optimisation';
import type { Part } from '../inventory';

export type OptimisationParameters = {
  period: DemandPeriod;
  periods: number;
  until: string;
  leadTimeDays: number;
  serviceLevel: number;
  orderingCost: number;
  holdingRate: number;
};
export type OptimisationStatus = 'recommended' | 'no-demand' | 'short-history';
export type PartOptimisation = {
  partId: string;
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  version: number;
  onHand: number;
  onOrder: number;
  /** Position by annual usage value, 1 for the highest. */
  rank: number;
  abc: AbcClass;
  /** Null without demand, or with too short a history to judge its variability. */
  xyz: XyzClass | null;
  status: OptimisationStatus;
  /** Why there is no recommendation. */
  note: string | null;
  demand: {
    /** Whole periods since the part was created, up to the periods analysed. */
    periods: number;
    /** Net demand in each of those periods, oldest first. */
    values: number[];
    mean: number;
    standardDeviation: number;
    coefficientOfVariation: number | null;
    annual: number;
    annualUsageValue: number;
    /** Every issue and return was a whole number of units. */
    wholeUnits: boolean;
  };
  leadTimeDemand: {
    model: DemandModel;
    mean: number;
    standardDeviation: number;
  } | null;
  current: {
    reorderPoint: number;
    reorderQuantity: number;
    /** What the reorder point achieves under the model; null when reordering is off. */
    serviceLevel: number | null;
    reorderNeeded: boolean;
  };
  recommended: {
    reorderPoint: number;
    safetyStock: number;
    /** Null for a part without a unit cost, whose holding cost is unknown. */
    reorderQuantity: number | null;
    serviceLevel: number;
    /** With both recommended settings, by the reorder rule. */
    reorderNeeded: boolean;
    suggestedOrderQuantity: number;
  } | null;
  /** Applying the recommendation would change a setting. */
  changes: boolean;
};
type ClassTotals = { parts: number; annualUsageValue: number };
export type StockOptimisation = {
  parameters: OptimisationParameters;
  window: { since: string; until: string; periodDays: number };
  summary: {
    parts: number;
    recommended: number;
    noDemand: number;
    shortHistory: number;
    changes: number;
    annualUsageValue: number;
    classes: Record<AbcClass, ClassTotals>;
    /** Parts by ABC and XYZ class together, such as AX; parts without XYZ are left out. */
    matrix: Record<`${AbcClass}${XyzClass}`, number>;
    reorderNeeded: { current: number; recommended: number };
  };
  items: PartOptimisation[];
  total: number;
  limit: number;
  offset: number;
};

export type AppliedOptimisation = {
  /** Parts whose settings changed, with the settings they had before. */
  changed: {
    previous: { reorderPoint: number; reorderQuantity: number };
    part: Part;
  }[];
  /** Parts whose settings already were the recommended ones. */
  unchanged: { partId: string; sku: string }[];
  /** Changed parts that now need ordering. */
  reorderNeeded: number;
};
