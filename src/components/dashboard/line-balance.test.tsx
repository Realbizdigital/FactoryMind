import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LineBalance } from './line-balance';
afterEach(cleanup);
const field = (label: string, station: number) =>
  screen.getByLabelText(`${label} for station ${station}`);
it('identifies the sample line bottleneck and demand shortfall', () => {
  render(<LineBalance />);
  expect(screen.getByRole('status')).toHaveTextContent('Bottleneck: Painting.');
  expect(screen.getByRole('status')).toHaveTextContent(
    'Relieving it raises the ceiling to'
  );
  expect(
    screen.getByText(/Takt time 32 s for 1,800 units\/day/)
  ).toHaveTextContent('below demand: Welding, Painting.');
  expect(screen.getByRole('table')).toHaveTextContent('Painting (bottleneck)');
  expect(screen.getByText(/Line balance efficiency: \d/)).toBeInTheDocument();
  expect(screen.getByLabelText('Report title')).toHaveValue(
    'Line bottleneck analysis'
  );
});
it('recalculates when a station changes and reports surplus capacity', () => {
  render(<LineBalance />);
  fireEvent.change(field('Parallel machines', 3), { target: { value: '3' } });
  fireEvent.change(field('Parallel machines', 2), { target: { value: '3' } });
  expect(screen.getByRole('status')).toHaveTextContent('Bottleneck: Cutting.');
  fireEvent.change(screen.getByLabelText('Daily demand (good units)'), {
    target: { value: '1000' },
  });
  expect(screen.getByText(/Capacity exceeds demand by/)).toHaveTextContent(
    'Demand needs 1 machine at Cutting'
  );
  fireEvent.change(screen.getByLabelText('Daily demand (good units)'), {
    target: { value: '' },
  });
  expect(screen.queryByText(/Takt time/)).not.toBeInTheDocument();
});
it('flags invalid assumptions and suppresses stale results', () => {
  render(<LineBalance />);
  fireEvent.change(field('Cycle time (s/unit)', 1), { target: { value: '' } });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Correct the highlighted line assumptions'
  );
  expect(field('Cycle time (s/unit)', 1)).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Line hours per day'), {
    target: { value: '30' },
  });
  expect(screen.getByLabelText('Line hours per day')).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reset sample line' }));
  expect(screen.getByRole('status')).toHaveTextContent('Bottleneck: Painting.');
});
it('adds and removes stations and explains stopped stations', () => {
  render(<LineBalance />);
  fireEvent.click(screen.getByRole('button', { name: 'Add station' }));
  expect(field('Station name', 5)).toHaveValue('Station 5');
  fireEvent.change(field('Availability (%)', 5), { target: { value: '0' } });
  expect(screen.getByRole('status')).toHaveTextContent(
    'Bottleneck: Station 5.'
  );
  expect(screen.getByRole('table')).toHaveTextContent('N/A (stopped)');
  expect(screen.getByText(/Line balance efficiency: N\/A/)).toBeInTheDocument();
  for (let station = 5; station > 1; station -= 1)
    fireEvent.click(
      screen.getByRole('button', { name: `Remove station ${station}` })
    );
  expect(
    screen.getByRole('button', { name: 'Remove station 1' })
  ).toBeDisabled();
  expect(screen.getByRole('status')).not.toHaveTextContent('Relieving it');
});
it('renders stations that share a name without key collisions', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<LineBalance />);
  fireEvent.change(field('Station name', 2), { target: { value: 'Cutting' } });
  expect(
    screen
      .getAllByRole('rowheader')
      .filter((cell) => cell.textContent?.startsWith('Cutting'))
  ).toHaveLength(2);
  expect(
    error.mock.calls.some((call) => String(call[0]).includes('same key'))
  ).toBe(false);
  error.mockRestore();
});
