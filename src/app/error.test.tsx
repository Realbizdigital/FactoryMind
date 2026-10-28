import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ErrorPage from './error';
afterEach(cleanup);
it('offers recovery without exposing exception messages or private data', () => {
  const reset = vi.fn();
  render(
    <ErrorPage
      error={new Error('Private database filename and account details')}
      reset={reset}
    />
  );
  expect(screen.getByRole('alert')).not.toHaveTextContent('Private database');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(reset).toHaveBeenCalledOnce();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/dashboard');
});
