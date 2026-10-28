vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
import { apiRequest } from '@/lib/api-client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { SaveAnalysis } from './save-analysis';
import { readHistory, type AnalysisDraft } from '@/lib/analysis-history';
const draft: AnalysisDraft = {
  kind: 'planning',
  title: 'My scenario',
  summary: 'Summary',
  metrics: { goodUnits: 12 },
};
beforeEach(() => localStorage.clear());
afterEach(cleanup);
it('saves only after explicit opt-in and accepts a custom title', () => {
  render(<SaveAnalysis draft={draft} />);
  expect(readHistory(localStorage).records).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Report title'), {
    target: { value: 'Shift 2 capacity plan' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to reports' }));
  expect(readHistory(localStorage).records[0].title).toBe(
    'Shift 2 capacity plan'
  );
  expect(
    screen.getByRole('button', { name: 'Saved to reports' })
  ).toBeDisabled();
});
it('enables saving again when a new analysis result arrives', () => {
  const view = render(<SaveAnalysis draft={draft} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save to reports' }));
  view.rerender(
    <SaveAnalysis draft={{ ...draft, summary: 'Different result' }} />
  );
  expect(screen.getByRole('button', { name: 'Save to reports' })).toBeEnabled();
});

it('saves to the server only when that destination is explicitly selected', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ id: 'server-report' });
  render(<SaveAnalysis draft={draft} />);
  fireEvent.change(screen.getByLabelText('Save destination'), {
    target: { value: 'server' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to reports' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Saved to reports' })
    ).toBeDisabled()
  );
  expect(apiRequest).toHaveBeenCalledWith(
    '/reports',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(draft) })
  );
  expect(readHistory(localStorage).records).toHaveLength(0);
});
it('shows server authorization failures without falling back to local storage', async () => {
  vi.mocked(apiRequest).mockRejectedValue(
    new Error('Sign in to access this resource.')
  );
  render(<SaveAnalysis draft={draft} />);
  fireEvent.change(screen.getByLabelText('Save destination'), {
    target: { value: 'server' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to reports' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in');
  expect(readHistory(localStorage).records).toHaveLength(0);
});
