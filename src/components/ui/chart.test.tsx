import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartContainer, ChartTooltipContent } from './chart';
vi.mock('recharts', async (original) => ({
  ...(await original<typeof import('recharts')>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
afterEach(cleanup);
it('preserves zero as a measured tooltip value after the chart upgrade', () => {
  render(
    <ChartContainer config={{ count: { label: 'Count' } }}>
      <ChartTooltipContent
        active
        payload={[
          {
            graphicalItemId: 'fixture-series',
            name: 'count',
            dataKey: 'count',
            value: 0,
            color: '#123456',
            payload: {},
          },
        ]}
      />
    </ChartContainer>
  );
  expect(screen.getByText('0')).toBeVisible();
});
it('accepts a valid tooltip item without an optional underlying data object', () => {
  render(
    <ChartContainer config={{ count: { label: 'Count' } }}>
      <ChartTooltipContent
        active
        payload={[
          {
            graphicalItemId: 'fixture-series',
            name: 'count',
            dataKey: 'count',
            value: 3,
            color: '#123456',
          },
        ]}
      />
    </ChartContainer>
  );
  expect(screen.getByText('3')).toBeVisible();
});
