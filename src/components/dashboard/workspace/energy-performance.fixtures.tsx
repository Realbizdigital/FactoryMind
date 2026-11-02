import { vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EnergyPerformanceSection } from './energy-performance';
import { apiRequest } from '@/lib/api-client';
import type { Asset, EnergyDay, EnergyPerformance } from '@/server/operations';

export const assets = [
  { id: 'a1', name: 'Press A' },
  { id: 'a2', name: 'Compressor' },
  { id: 'a3', name: 'Line end' },
] as Asset[];
export const measured = (
  date: string,
  period: EnergyDay['period'],
  energy: number,
  goodUnits: number,
  expected: number,
  cusum: number,
  flag: EnergyDay['flag'] = null
): EnergyDay => ({
  date,
  period,
  coverage: 1,
  energy,
  goodUnits,
  energyPerUnit: energy / goodUnits,
  expected,
  lower: expected - 5,
  upper: expected + 5,
  flag,
  cusum,
  extrapolated: false,
});
export const fitted: EnergyPerformance = {
  parameters: {
    assetIds: ['a1', 'a2'],
    outputAssetIds: ['a1'],
    metric: 'energy_kwh',
    measure: 'counter',
    confidence: 0.95,
    baseline: { start: '2026-09-28', end: '2026-10-01', days: 4 },
    reporting: { start: '2026-10-02', end: '2026-10-05', days: 4 },
  },
  data: {
    assets: [
      { assetId: 'a1', name: 'Press A', readings: 193, resets: 0, gaps: 0 },
      { assetId: 'a2', name: 'Compressor', readings: 192, resets: 1, gaps: 2 },
    ],
    output: [{ assetId: 'a1', name: 'Press A', runs: 8 }],
    maximumGapHours: 26,
  },
  status: 'fitted',
  reason: null,
  model: {
    days: 4,
    degreesOfFreedom: 2,
    intercept: {
      estimate: 50,
      standardError: 1.25,
      tStatistic: 40,
      pValue: 0.0006,
    },
    slope: {
      estimate: 0.5,
      standardError: 0.004,
      tStatistic: 125,
      pValue: 0.00006,
    },
    rSquared: 0.9993,
    residualStandardError: 2.04,
    production: { minimum: 100, maximum: 400, mean: 250 },
  },
  baseline: {
    days: 4,
    energy: 700,
    goodUnits: 1000,
    energyPerUnit: 0.7,
    flagged: { above: 0, below: 0 },
  },
  reporting: {
    days: 3,
    energy: 450,
    goodUnits: 800,
    energyPerUnit: 0.5625,
    flagged: { above: 1, below: 1 },
    expected: 500,
    expectedEnergyPerUnit: 0.625,
    savings: 50,
    savingsLower: 31.5,
    savingsUpper: 68.5,
    savingsPercent: 10,
    extrapolated: 0,
  },
  daily: [
    measured('2026-09-28', 'baseline', 102, 100, 100, 2),
    measured('2026-09-29', 'baseline', 98, 100, 100, 0),
    measured('2026-09-30', 'baseline', 252, 400, 250, 2),
    measured('2026-10-01', 'baseline', 248, 400, 250, 0),
    measured('2026-10-02', 'reporting', 260, 400, 250, 10, 'above'),
    {
      ...measured('2026-10-03', 'reporting', 0, 300, 0, 0),
      coverage: 0.9583,
      energy: null,
      energyPerUnit: null,
      expected: null,
      lower: null,
      upper: null,
      cusum: null,
    },
    measured('2026-10-04', 'reporting', 60, 100, 100, -30, 'below'),
    measured('2026-10-05', 'reporting', 130, 300, 200, -100),
  ],
  weekly: [
    {
      start: '2026-09-28',
      period: 'baseline',
      days: 4,
      energy: 700,
      goodUnits: 1000,
      energyPerUnit: 0.7,
      expected: 700,
    },
    {
      start: '2026-09-28',
      period: 'reporting',
      days: 3,
      energy: 450,
      goodUnits: 800,
      energyPerUnit: 0.5625,
      expected: 500,
    },
  ],
  interpretation:
    'Over 4 measured baseline days, daily energy = 50 + 0.5 × good units.',
};
export const insufficient: EnergyPerformance = {
  ...fitted,
  status: 'insufficient-data',
  reason: 'too-few-days',
  model: null,
  reporting: {
    ...fitted.reporting,
    flagged: { above: 0, below: 0 },
    expected: null,
    expectedEnergyPerUnit: null,
    savings: null,
    savingsLower: null,
    savingsUpper: null,
    savingsPercent: null,
  },
  daily: fitted.daily.map((day) => ({
    ...day,
    expected: null,
    lower: null,
    upper: null,
    flag: null,
    cusum: null,
  })),
  weekly: fitted.weekly.map((week) => ({ ...week, expected: null })),
  interpretation:
    '3 baseline days of 4 had readings covering all 24 hours on every asset; a baseline model needs at least 10.',
};
export function setup() {
  render(<EnergyPerformanceSection assets={assets} />);
}
export const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
export const meters = (...ids: string[]) => {
  const select = screen.getByLabelText('Energy meters') as HTMLSelectElement;
  for (const option of Array.from(select.options))
    option.selected = ids.includes(option.value);
  fireEvent.change(select);
};
export const analyse = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'Analyse energy performance' })
  );
export const requested = (call = 0) =>
  new URL(
    'http://localhost' + String(vi.mocked(apiRequest).mock.calls[call][0])
  );
export const card = (label: string) => screen.getByText(label).parentElement;
