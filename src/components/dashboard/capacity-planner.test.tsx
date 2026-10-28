import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CapacityPlanner } from './capacity-planner';
afterEach(cleanup);
it('calculates a comparison without an external service', () => {
  render(<CapacityPlanner />);
  expect(screen.getByRole('table')).toBeVisible();
  expect(screen.getByText(/Scenario energy cost per good unit:/)).toBeVisible();
});
it('rejects blank assumptions and suppresses stale estimates', () => {
  render(<CapacityPlanner />);
  fireEvent.change(
    screen.getByLabelText('Scheduled hours per day', {
      selector: '#scenario-hours',
    }),
    { target: { value: '' } }
  );
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Correct the highlighted assumptions'
  );
});
it('copies assumptions explicitly and handles zero output', () => {
  render(<CapacityPlanner />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Copy baseline to scenario' })
  );
  expect(
    screen.getByLabelText('Availability (%)', {
      selector: '#scenario-availability',
    })
  ).toHaveValue(85);
  fireEvent.change(
    screen.getByLabelText('Good quality (%)', {
      selector: '#scenario-quality',
    }),
    { target: { value: '0' } }
  );
  expect(
    screen.getByText(/Scenario energy cost per good unit:/)
  ).toHaveTextContent('N/A (no good units)');
});
