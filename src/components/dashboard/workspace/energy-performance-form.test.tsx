import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { EnergyPerformanceSection } from './energy-performance';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { Asset } from '@/server/operations';
import {
  analyse,
  choose,
  fitted,
  meters,
  setup,
} from './energy-performance.fixtures';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-28T10:00:00.000Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('refuses incomplete forms and shows errors', async () => {
  setup();
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose at least one metered asset.'
  );
  meters('a1');
  choose('Energy reading key', ' ');
  analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Enter the reading key of the energy counter or power samples.'
  );
  choose('Energy reading key', 'kwh');
  choose('Baseline to', '');
  analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Enter the first and last day of both periods.'
  );
  expect(apiRequest).not.toHaveBeenCalled();
  choose('Baseline to', '2026-09-29');
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError(
      'Choose a baseline of 10-366 days that ends before a reporting period of 1-366 days.',
      400
    )
  );
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose a baseline of 10-366 days'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The energy performance could not be loaded.'
  );
});

it('limits the meters to twenty', async () => {
  const many = Array.from({ length: 21 }, (_, index) => ({
    id: `m${index}`,
    name: `Meter ${index}`,
  })) as Asset[];
  render(<EnergyPerformanceSection assets={many} />);
  meters(...many.map((asset) => asset.id));
  analyse();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose at most 20 metered assets.'
  );
  expect(apiRequest).not.toHaveBeenCalled();
});

it('ignores a response after the inputs change', async () => {
  let finish!: (value: never) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  setup();
  meters('a1');
  analyse();
  expect(screen.getByRole('button', { name: 'Analysing...' })).toBeDisabled();
  choose('Reporting from', '2026-10-01');
  await act(async () => finish(fitted as never));
  expect(screen.queryByText('Energy saved')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Analyse energy performance' })
  ).toBeEnabled();
});
