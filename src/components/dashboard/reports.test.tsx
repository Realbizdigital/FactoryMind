import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Reports } from './reports';
import { readHistory, saveAnalysis } from '@/lib/analysis-history';
beforeEach(() => localStorage.clear());
afterEach(cleanup);
function seed() {
  saveAnalysis(localStorage, {
    kind: 'ergonomics',
    title: 'Packing bench',
    summary: 'Raise work surface',
    metrics: { ergonomics: 76 },
  });
}
it('shows an actionable empty state', async () => {
  render(<Reports />);
  expect(await screen.findByText(/No saved reports yet/)).toBeVisible();
  expect(
    screen.getByRole('link', { name: /Create a capacity plan/ })
  ).toHaveAttribute('href', '/dashboard/planning');
});
it('filters and persists review changes', async () => {
  seed();
  render(<Reports />);
  expect(await screen.findByText('Packing bench')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));
  expect(readHistory(localStorage).records[0].status).toBe('reviewed');
  fireEvent.change(screen.getByLabelText('Review status'), {
    target: { value: 'new' },
  });
  expect(screen.queryByText('Packing bench')).not.toBeInTheDocument();
  expect(screen.getByText('No reports match these filters.')).toBeVisible();
});
it('keeps sample reports separate from saved data', async () => {
  seed();
  render(<Reports />);
  await screen.findByText('Packing bench');
  fireEvent.click(screen.getByRole('button', { name: 'Show sample reports' }));
  expect(screen.getByText(/Sample data -/)).toBeVisible();
  expect(readHistory(localStorage).records).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show my reports' }));
  expect(await screen.findByText('Packing bench')).toBeVisible();
});
it('requires confirmation before deleting reports', async () => {
  seed();
  render(<Reports />);
  await screen.findByText('Packing bench');
  fireEvent.click(screen.getByRole('button', { name: 'Clear saved reports' }));
  expect(readHistory(localStorage).records).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(readHistory(localStorage).records).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Delete report' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
  await waitFor(() =>
    expect(readHistory(localStorage).records).toHaveLength(0)
  );
});
it('rejects reversed date ranges', async () => {
  seed();
  render(<Reports />);
  await screen.findByText('Packing bench');
  fireEvent.change(screen.getByLabelText('From date (UTC)'), {
    target: { value: '2026-10-03' },
  });
  fireEvent.change(screen.getByLabelText('Through date (UTC)'), {
    target: { value: '2026-10-01' },
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'from date must be on or before'
  );
  expect(
    screen.getByRole('button', { name: 'Export filtered CSV' })
  ).toBeDisabled();
});
it('explains when the browser blocks the CSV download', async () => {
  seed();
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    throw new Error('blocked');
  });
  render(<Reports />);
  await screen.findByText('Packing bench');
  fireEvent.click(screen.getByRole('button', { name: 'Export filtered CSV' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The report could not be downloaded in this browser.'
  );
  create.mockRestore();
});
