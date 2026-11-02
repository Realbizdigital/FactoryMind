import { render } from '@testing-library/react';
import type {
  Asset,
  IsolationProcedure,
  Permit,
  WorkOrder,
} from '@/server/operations';
import type { Perform } from './types';

export const messages: string[] = [];
export const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
export const asset = { id: 'press', name: 'Press 4' } as Asset;
export const POINTS = [
  {
    position: 1,
    energyType: 'electrical' as const,
    location: 'MCC-3, bucket 12',
    method: 'Open the breaker, fit a lock and tag',
    verification: 'Press start; nothing moves',
  },
  {
    position: 2,
    energyType: 'hydraulic' as const,
    location: 'Valve HV-2',
    method: 'Close the valve and bleed to tank',
    verification: 'Gauge PI-2 reads 0 bar',
  },
];
export const procedure: IsolationProcedure = {
  assetId: 'press',
  points: POINTS,
  version: 2,
  updatedAt: '2026-11-01T08:00:00.000Z',
};
export const step = (by: string, at: string) => ({
  by,
  at,
  recordedBy: 'Alice',
});
export const permit: Permit = {
  id: 'ptw-2',
  number: 'PTW-000002',
  workOrderId: 'wo',
  workOrderTitle: 'Replace die',
  assetId: 'press',
  assetName: 'Press 4',
  riskClass: null,
  procedureVersion: 2,
  status: 'issued',
  note: 'Night shift',
  issuedAt: '2026-11-01T08:00:00.000Z',
  issuedByName: 'Alice',
  closedAt: null,
  closedByName: null,
  isolations: [
    {
      ...POINTS[0],
      applied: step('Ana Ruiz', '2026-11-01T08:05:00.000Z'),
      verified: step('Ana Ruiz', '2026-11-01T08:06:00.000Z'),
      removed: null,
    },
    { ...POINTS[1], applied: null, verified: null, removed: null },
  ],
  isolated: false,
  restored: false,
  version: 3,
  updatedAt: '2026-11-01T08:06:00.000Z',
};
export const order = {
  id: 'wo',
  title: 'Replace die',
  status: 'open',
  isolation: {
    required: true,
    permit: {
      id: 'ptw-2',
      number: 'PTW-000002',
      status: 'issued',
      isolated: false,
      restored: false,
    },
  },
} as WorkOrder;
export function open(view: ReturnType<typeof render>) {
  view.container.querySelector('details')!.open = true;
}
