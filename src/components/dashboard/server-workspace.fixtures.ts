import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { apiRequest } from '@/lib/api-client';

export const report = {
  id: 'report-one',
  title: 'Stored plan fixture',
  summary: 'Summary',
  kind: 'planning',
  status: 'new',
  version: 3,
  metrics: {},
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
export const empty = { items: [], total: 0, limit: 100, offset: 0 };
const unranked = {
  asOf: '2026-10-28T00:00:00.000Z',
  comparedWith: '2026-09-28T00:00:00.000Z',
  bands: { good: 0, watch: 0, poor: 0, critical: 0 },
  ...empty,
};
/** Answer requests a test does not look at: an empty page or an empty ranking. */
export const other = (path: string) =>
  (path.startsWith('/assets/health') ? unranked : empty) as never;
export const snapshot = {
  workspace: { ownerId: 'alice', ownerName: 'Alice', role: 'owner' },
  summary: {
    maintenance: {
      overdue: 2,
      critical: 1,
      dueNext24Hours: 3,
      unscheduled: 0,
    },
    assetStatus: { active: 0, maintenance: 0, offline: 0, retired: 0 },
    telemetryHealth: { windowHours: 24, assetsWithoutRecentSamples: 0 },
    alerts: { open: 4, acknowledged: 1, critical: 2 },
    inventory: { belowReorderPoint: 4, toReorder: 3, stockValue: 1200 },
    assets: 0,
    openWorkOrders: 0,
    reports: 1,
    reportsAwaitingReview: 1,
    samplesReceivedLast24Hours: 0,
  },
  assets: empty,
  workOrders: empty,
  reports: { ...empty, items: [report], total: 1 },
  audit: { ...empty, limit: 20 },
  alertRules: empty,
  alerts: empty,
  maintenanceSchedules: {
    ...empty,
    items: [
      {
        id: 'schedule-one',
        assetId: null,
        title: 'Weekly check',
        description: '',
        priority: 'low',
        maintenanceType: 'inspection',
        intervalDays: 7,
        leadDays: 0,
        nextDueAt: '2026-11-01T00:00:00.000Z',
        active: true,
        lastGeneratedAt: null,
        version: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    total: 1,
  },
  parts: empty,
};
/** Answer the workspace snapshot and schedule runs in each test, and an empty page otherwise. */
export function mockWorkspaceSnapshot() {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/account/workspace') return snapshot as never;
      if (path === '/maintenance-schedules/run')
        return {
          generated: [],
          skippedOccurrences: 2,
          skippedRetiredAssets: 0,
          limited: false,
        } as never;
      return other(path);
    });
  });
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });
}
