import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
const mocks = vi.hoisted(() => ({
  state: { message: '', errors: {} as Record<string, string[]> },
  action: vi.fn(),
}));
vi.mock('react-dom', async () => ({
  ...(await vi.importActual('react-dom')),
  useFormState: () => [mocks.state, mocks.action],
  useFormStatus: () => ({ pending: false }),
}));
vi.mock('@/app/actions/factory', () => ({ runOptimization: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
import { OptimizationForm } from './optimization-form';
afterEach(cleanup);
it('renders default goals and editable constraints', () => {
  render(<OptimizationForm />);
  expect(
    screen.getByRole('checkbox', { name: 'Maximize Throughput' })
  ).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'Minimize Energy Consumption' })
  ).not.toBeChecked();
  expect(screen.getByLabelText('Constraints')).toHaveValue(
    'Maintain quality score above 98%. Conveyor speed not to exceed 1.5 m/s.'
  );
  expect(
    screen.getByRole('button', { name: 'Run Optimization' })
  ).toHaveAttribute('type', 'submit');
});
it('shows field errors returned by the server action', () => {
  mocks.state = {
    message: 'Invalid form data.',
    errors: { constraints: ['Please provide at least one constraint.'] },
  };
  render(<OptimizationForm />);
  expect(
    screen.getByText('Please provide at least one constraint.')
  ).toBeVisible();
});

it('submits selected goal values and edited constraints under the action field names', () => {
  mocks.state = { message: '', errors: {} };
  render(<OptimizationForm />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Minimize Energy Consumption' }));
  fireEvent.change(screen.getByLabelText('Constraints'), { target: { value: 'Keep energy below 50 kWh' } });
  const element = screen.getByRole('button', { name: 'Run Optimization' }).closest('form')!;
  let submitted: FormData | undefined;
  element.addEventListener('submit', event => { event.preventDefault(); submitted = new FormData(element); });
  fireEvent.submit(element);
  expect(submitted!.getAll('optimizationGoals')).toEqual(['Maximize Throughput', 'Minimize Energy Consumption', 'Improve Operator Ergonomics']);
  expect(submitted!.get('constraints')).toBe('Keep energy below 50 kWh');
});
