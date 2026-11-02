import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { StockOptimisationSection } from './stock-optimisation';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type {
  AppliedOptimisation,
  PartOptimisation,
  StockOptimisation,
} from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const parameters = {
  period: 'month' as const,
  periods: 12,
  until: '2026-10-28T00:00:00.000Z',
  leadTimeDays: 14,
  serviceLevel: 0.95,
  orderingCost: 50,
  holdingRate: 0.25,
};
const belt: PartOptimisation = {
  partId: 'p1',
  sku: 'BELT',
  name: 'V-belt',
  unit: 'each',
  unitCost: 25,
  version: 7,
  onHand: 30,
  onOrder: 0,
  rank: 1,
  abc: 'A',
  xyz: 'X',
  status: 'recommended',
  note: null,
  demand: {
    periods: 12,
    values: [20, 22, 18, 21, 19, 20, 23, 17, 20, 21, 19, 20],
    mean: 20,
    standardDeviation: 1.65,
    coefficientOfVariation: 0.0825,
    annual: 240,
    annualUsageValue: 6000,
    wholeUnits: true,
  },
  leadTimeDemand: { model: 'normal', mean: 9.2, standardDeviation: 1.12 },
  current: {
    reorderPoint: 5,
    reorderQuantity: 10,
    serviceLevel: 0.0001,
    reorderNeeded: false,
  },
  recommended: {
    reorderPoint: 12,
    safetyStock: 2.8,
    reorderQuantity: 44,
    serviceLevel: 0.9938,
    reorderNeeded: false,
    suggestedOrderQuantity: 0,
  },
  changes: true,
};
const seal: PartOptimisation = {
  ...belt,
  partId: 'p2',
  sku: 'SEAL',
  name: 'Shaft seal',
  version: 3,
  rank: 2,
  abc: 'B',
  xyz: 'Z',
  leadTimeDemand: { model: 'poisson', mean: 0.82, standardDeviation: 0.9 },
  current: {
    reorderPoint: 0,
    reorderQuantity: 0,
    serviceLevel: null,
    reorderNeeded: false,
  },
  recommended: {
    reorderPoint: 3,
    safetyStock: 2.18,
    reorderQuantity: null,
    serviceLevel: 0.9895,
    reorderNeeded: true,
    suggestedOrderQuantity: 4,
  },
};
const spare: PartOptimisation = {
  ...belt,
  partId: 'p3',
  sku: 'SPARE',
  name: 'Gearbox',
  rank: 3,
  abc: 'C',
  xyz: null,
  status: 'no-demand',
  note: 'SPARE had no demand in the 12 months analysed.',
  leadTimeDemand: null,
  recommended: null,
  changes: false,
  demand: { ...belt.demand, mean: 0, coefficientOfVariation: null },
};
const report: StockOptimisation = {
  parameters,
  window: {
    since: '2025-10-28T00:00:00.000Z',
    until: parameters.until,
    periodDays: 30.4375,
  },
  summary: {
    parts: 3,
    recommended: 2,
    noDemand: 1,
    shortHistory: 0,
    changes: 2,
    annualUsageValue: 6400,
    classes: {
      A: { parts: 1, annualUsageValue: 6000 },
      B: { parts: 1, annualUsageValue: 400 },
      C: { parts: 1, annualUsageValue: 0 },
    },
    matrix: {
      AX: 1,
      AY: 0,
      AZ: 0,
      BX: 0,
      BY: 0,
      BZ: 1,
      CX: 0,
      CY: 0,
      CZ: 0,
    },
    reorderNeeded: { current: 0, recommended: 1 },
  },
  items: [belt, seal, spare],
  total: 3,
  limit: 100,
  offset: 0,
};
const defaults =
  'period=month&periods=12&leadTimeDays=14&serviceLevel=0.95&orderingCost=50&holdingRate=0.25&limit=100';

function setup(canApply = true) {
  const messages: string[] = [];
  const perform = vi.fn<Perform>(async (run, success) => {
    try {
      const result = await run();
      messages.push(typeof success === 'function' ? success(result) : success);
    } catch (cause) {
      messages.push((cause as Error).message);
    }
  });
  render(
    <StockOptimisationSection
      canApply={canApply}
      busy={false}
      perform={perform}
    />
  );
  return { perform, messages };
}
async function analyse() {
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Analyse spare-parts stock' })
    );
  });
}

it('analyses with the default parameters and shows current against recommended', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report);
  setup();
  await analyse();
  expect(apiRequest).toHaveBeenCalledWith(
    '/inventory/optimisation?' + defaults + '&offset=0'
  );
  expect(
    screen.getByText(/3 active parts analysed over 12 months/)
  ).toHaveTextContent(
    '2 with a recommendation, 1 without demand and 0 with too short a history'
  );
  expect(screen.getByText(/Annual usage value 6,400/)).toHaveTextContent(
    'A: 1 part (6,000), B: 1 part (400), C: 1 part (0). 2 recommendations would change settings. 0 parts need ordering now, and 1 would with every recommendation applied.'
  );
  const matrix = screen.getByRole('table', { name: /ABC/ });
  expect(
    within(matrix).getByRole('row', { name: 'A 1 0 0' })
  ).toBeInTheDocument();
  const rows = within(
    screen.getByRole('table', { name: /highest usage value first/ })
  ).getAllByRole('row');
  expect(rows[1]).toHaveTextContent(
    'Apply to BELT V-beltAX20 each (CV 0.08)9.2 (normal)5 → 1210 → 440.0% → 99.4%No order needed'
  );
  // Without a unit cost the quantity stays; reordering off has no service level yet.
  expect(rows[2]).toHaveTextContent('0.82 (Poisson)0 → 30off → 99.0%Reorder 4');
  expect(rows[3]).toHaveTextContent(
    'SPARE GearboxC0 eachSPARE had no demand in the 12 months analysed.'
  );
  expect(screen.queryByLabelText('Apply to SPARE')).not.toBeInTheDocument();
});

it('sends the chosen history, costs and filters', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...report, items: [] });
  setup();
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change('Demand history', 'week:52');
  change('Supplier lead time (days)', '21');
  change('Service level (%)', '99.5');
  change('Cost per order', '120');
  change('Holding cost (% of unit cost a year)', '30');
  change('ABC class shown', 'A');
  fireEvent.click(
    screen.getByLabelText('Only parts whose settings would change')
  );
  await analyse();
  expect(apiRequest).toHaveBeenCalledWith(
    '/inventory/optimisation?period=week&periods=52&leadTimeDays=21&serviceLevel=0.995&orderingCost=120&holdingRate=0.3&limit=100&abc=A&changed=true&offset=0'
  );
  expect(screen.getByText('No parts match.')).toBeInTheDocument();
});

it('refuses parameters out of range before asking the server', async () => {
  setup();
  const cases: [string, string, string][] = [
    [
      'Supplier lead time (days)',
      '1.5',
      'Enter a supplier lead time of 1 to 365 whole days.',
    ],
    ['Service level (%)', '50', 'Enter a service level from 80% to 99.9%.'],
    ['Cost per order', '0', 'Enter a cost per order above 0, up to 1,000,000.'],
    [
      'Holding cost (% of unit cost a year)',
      '',
      'Enter a holding cost from 1% to 100% of the unit cost a year.',
    ],
  ];
  for (const [label, value, message] of cases) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    // Submitted past the browser's own checks, which empty fields pass anyway.
    fireEvent.submit(
      screen
        .getByRole('button', { name: 'Analyse spare-parts stock' })
        .closest('form')!
    );
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    fireEvent.change(screen.getByLabelText('Supplier lead time (days)'), {
      target: { value: '14' },
    });
    fireEvent.change(screen.getByLabelText('Service level (%)'), {
      target: { value: '95' },
    });
    fireEvent.change(screen.getByLabelText('Cost per order'), {
      target: { value: '50' },
    });
    fireEvent.change(
      screen.getByLabelText('Holding cost (% of unit cost a year)'),
      { target: { value: '25' } }
    );
  }
  expect(apiRequest).not.toHaveBeenCalled();
});

it('applies the selected recommendations with the reviewed parameters, then analyses again', async () => {
  const applied: AppliedOptimisation = {
    changed: [
      {
        previous: { reorderPoint: 0, reorderQuantity: 0 },
        part: { id: 'p2', reorderNeeded: true } as never,
      },
    ],
    unchanged: [{ partId: 'p1', sku: 'BELT' }],
    reorderNeeded: 1,
  };
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce(applied)
    .mockResolvedValueOnce(report);
  const { messages } = setup();
  await analyse();
  const apply = screen.getByRole('button', {
    name: /Apply to 0 selected parts/,
  });
  expect(apply).toBeDisabled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Select every change shown' })
  );
  fireEvent.click(screen.getByLabelText('Write reorder quantities'));
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Apply to 2 selected parts' })
    );
  });
  expect(apiRequest).toHaveBeenNthCalledWith(
    2,
    '/inventory/optimisation/apply',
    {
      method: 'POST',
      body: JSON.stringify({
        parameters,
        settings: ['reorderPoint'],
        parts: [
          { partId: 'p1', version: 7 },
          { partId: 'p2', version: 3 },
        ],
      }),
    }
  );
  expect(messages).toEqual([
    'Applied recommendations to 1 part. 1 part already had the recommended settings. 1 part now needs ordering: draft an order from the reorder suggestions under Purchase orders.',
  ]);
  // The reviewed versions are spent, so the parts are analysed again.
  expect(apiRequest).toHaveBeenNthCalledWith(
    3,
    '/inventory/optimisation?' + defaults + '&offset=0'
  );
  expect(
    screen.getByRole('button', { name: 'Apply to 0 selected parts' })
  ).toBeDisabled();
});

it('selects single parts and needs a setting to write', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report);
  setup();
  await analyse();
  fireEvent.click(screen.getByLabelText('Apply to SEAL'));
  expect(
    screen.getByRole('button', { name: 'Apply to 1 selected part' })
  ).toBeEnabled();
  fireEvent.click(screen.getByLabelText('Write reorder points'));
  fireEvent.click(screen.getByLabelText('Write reorder quantities'));
  expect(
    screen.getByRole('button', { name: 'Apply to 1 selected part' })
  ).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Write reorder points'));
  fireEvent.click(screen.getByLabelText('Apply to SEAL'));
  expect(
    screen.getByRole('button', { name: 'Apply to 0 selected parts' })
  ).toBeDisabled();
});

it('shows the analysis without apply controls to viewers', async () => {
  vi.mocked(apiRequest).mockResolvedValue(report);
  setup(false);
  await analyse();
  expect(screen.getByText('BELT')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: /Apply to/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Apply to/ })).toBeNull();
});

it('restarts a list of changes after applying, since applied parts leave it', async () => {
  const page = { ...report, total: 250, offset: 100 };
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ ...report, total: 250 })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ changed: [], unchanged: [], reorderNeeded: 0 })
    .mockResolvedValue(report);
  setup();
  fireEvent.click(
    screen.getByLabelText('Only parts whose settings would change')
  );
  await analyse();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Next parts' }));
  });
  fireEvent.click(screen.getByLabelText('Apply to BELT'));
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Apply to 1 selected part' })
    );
  });
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/inventory/optimisation?' + defaults + '&changed=true&offset=0'
  );
});

it('pages through large workspaces', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...report, total: 250 });
  setup();
  await analyse();
  expect(screen.getByRole('button', { name: 'Previous parts' })).toBeDisabled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Next parts' }));
  });
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/inventory/optimisation?' + defaults + '&offset=100'
  );
});

it('reports failures and ignores an answer to a changed question', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(
    new BackendRequestError(
      'End the analysis no more than five minutes in the future.',
      400,
      'r1',
      'INVALID_DATE_RANGE'
    )
  );
  setup();
  await analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'End the analysis no more than five minutes in the future.'
  );
  vi.mocked(apiRequest).mockRejectedValueOnce('offline');
  await analyse();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The stock optimisation could not be loaded.'
  );
  let answer: (value: StockOptimisation) => void = () => {};
  vi.mocked(apiRequest).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  await analyse();
  expect(screen.getByRole('button', { name: 'Analysing...' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Supplier lead time (days)'), {
    target: { value: '30' },
  });
  await act(async () => answer(report));
  expect(screen.queryByText('BELT')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Analyse spare-parts stock' })
  ).toBeEnabled();
});
