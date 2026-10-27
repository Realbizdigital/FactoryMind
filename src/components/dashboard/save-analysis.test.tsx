import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
