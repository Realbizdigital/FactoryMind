import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Calendar } from './calendar';
afterEach(cleanup);
it('selects a date through an accessible day button after the calendar upgrade', () => {
  const selected = vi.fn();
  render(
    <Calendar
      mode="single"
      defaultMonth={new Date(2026, 9, 1)}
      onSelect={selected}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: /October 20/ }));
  expect(selected.mock.calls[0][0]).toEqual(new Date(2026, 9, 20));
});
it('navigates to another month using labeled controls', () => {
  render(<Calendar mode="single" defaultMonth={new Date(2026, 9, 1)} />);
  fireEvent.click(screen.getByRole('button', { name: /next month/i }));
  expect(screen.getByRole('button', { name: /November 20/ })).toBeVisible();
});
