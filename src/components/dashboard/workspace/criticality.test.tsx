import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ClassBadge,
  CriticalityPanel,
  CriticalitySection,
  suggestedPriority,
} from './criticality';
import { apiRequest } from '@/lib/api-client';
import {
  classPriority as classPriorityOf,
  riskClassOf,
} from '@/lib/criticality';
import type {
  Asset,
  AssetCriticality,
  CriticalityReport,
  WorkRequest,
} from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
let messages: string[];
const perform: Perform = async (run, success) => {
  const result = await run();
  messages.push(typeof success === 'function' ? success(result) : success);
};
beforeEach(() => {
  messages = [];
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const assessment: AssetCriticality = {
  assetId: 'boiler',
  safety: 5,
  environment: 2,
  production: 3,
  cost: 1,
  likelihood: 3,
  consequence: 5,
  riskScore: 15,
  riskClass: 'A',
  defaultPriority: 'high',
  note: 'Steam release at the operator panel',
  assessedAt: '2026-10-20T08:00:00.000Z',
  assessedByName: 'Ana Ruiz',
  version: 2,
};
const asset = (criticality: AssetCriticality | null = null): Asset => ({
  id: 'boiler',
  parentId: null,
  name: 'Boiler 1',
  equipmentType: 'Boiler',
  location: '',
  status: 'active',
  criticality,
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const sentBody = () =>
  JSON.parse(String(vi.mocked(apiRequest).mock.calls[0][1]?.body));
const pick = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('shows the assessment in words and lets planners reassess at the stored version', async () => {
  vi.mocked(apiRequest).mockResolvedValue({
    ...assessment,
    likelihood: 1,
    riskScore: 5,
    riskClass: 'C',
  });
  render(
    <CriticalityPanel
      asset={asset(assessment)}
      canManage
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText('Criticality of Boiler 1: class A, risk 15 of 25')
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'Worst consequence 5 (catastrophic) × likelihood 3 (possible) = risk 15. New work on Boiler 1 defaults to high priority.'
    )
  ).toBeInTheDocument();
  expect(screen.getByText(/Assessed by Ana Ruiz/)).toBeInTheDocument();
  expect(screen.getByLabelText('Safety consequence for Boiler 1')).toHaveValue(
    '5'
  );
  pick('Likelihood of failure for Boiler 1', '1');
  fireEvent.click(
    screen.getByRole('button', { name: 'Save assessment of Boiler 1' })
  );
  await vi.waitFor(() =>
    expect(messages).toEqual(['Boiler 1 assessed as class C (risk 5).'])
  );
  expect(vi.mocked(apiRequest).mock.calls[0][0]).toBe(
    '/assets/boiler/criticality'
  );
  expect(sentBody()).toEqual({
    safety: 5,
    environment: 2,
    production: 3,
    cost: 1,
    likelihood: 1,
    note: 'Steam release at the operator panel',
    version: 2,
  });
});

it('assesses an asset for the first time at version 0', async () => {
  vi.mocked(apiRequest).mockResolvedValue(assessment);
  render(
    <CriticalityPanel
      asset={asset()}
      canManage
      busy={false}
      perform={perform}
    />
  );
  expect(
    screen.getByText(
      'Not assessed: new work on Boiler 1 defaults to medium priority.'
    )
  ).toBeInTheDocument();
  pick('Safety consequence for Boiler 1', '5');
  pick('Likelihood of failure for Boiler 1', '3');
  fireEvent.change(screen.getByLabelText('Basis for the scores of Boiler 1'), {
    target: { value: 'Steam release' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Save assessment of Boiler 1' })
  );
  await vi.waitFor(() => expect(messages).toHaveLength(1));
  expect(sentBody()).toMatchObject({
    safety: 5,
    environment: 1,
    likelihood: 3,
    note: 'Steam release',
    version: 0,
  });
});

it('shows the assessment without a form to those who cannot assess', () => {
  render(
    <CriticalityPanel
      asset={asset(assessment)}
      canManage={false}
      busy={false}
      perform={perform}
    />
  );
  expect(screen.getByText(assessment.note)).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByLabelText(/consequence for Boiler 1/)).toBeNull();
});

it('names the class in words, never by colour alone', () => {
  const { container } = render(<ClassBadge riskClass={null} />);
  expect(container).toBeEmptyDOMElement();
  render(<ClassBadge riskClass="B" />);
  expect(screen.getByText('Class B')).toBeInTheDocument();
});

it('suggests the more urgent of the urgency and the asset class', () => {
  const request = (urgency: WorkRequest['urgency'], assetId: string | null) =>
    ({ urgency, assetId }) as WorkRequest;
  const assets = [asset(assessment)];
  expect(suggestedPriority(request('low', 'boiler'), assets)).toBe('high');
  expect(suggestedPriority(request('normal', null), assets)).toBe('medium');
  expect(suggestedPriority(request('urgent', 'boiler'), assets)).toBe('high');
  const minor = asset({ ...assessment, defaultPriority: 'low' });
  expect(suggestedPriority(request('normal', 'boiler'), [minor])).toBe(
    'medium'
  );
  expect(suggestedPriority(request('low', 'boiler'), [asset()])).toBe('low');
});

it('draws the risk matrix and lists assets by class', () => {
  const scale = [1, 2, 3, 4, 5];
  const report: CriticalityReport = {
    matrix: [...scale].reverse().flatMap((likelihood) =>
      scale.map((consequence) => ({
        likelihood,
        consequence,
        riskScore: likelihood * consequence,
        riskClass: riskClassOf(likelihood * consequence),
        assets: likelihood === 3 && consequence === 5 ? 1 : 0,
      }))
    ),
    classes: [
      {
        riskClass: 'A',
        minimumRisk: 15,
        defaultPriority: 'high',
        assets: 1,
        truncated: false,
        items: [
          {
            assetId: 'boiler',
            name: 'Boiler 1',
            equipmentType: 'Boiler',
            status: 'active',
            consequence: 5,
            likelihood: 3,
            riskScore: 15,
            assessedAt: assessment.assessedAt,
          },
        ],
      },
      {
        riskClass: 'B',
        minimumRisk: 8,
        defaultPriority: 'medium',
        assets: 0,
        truncated: false,
        items: [],
      },
      {
        riskClass: 'C',
        minimumRisk: 1,
        defaultPriority: 'low',
        assets: 0,
        truncated: false,
        items: [],
      },
    ],
    unassessed: {
      assets: 101,
      truncated: true,
      items: [
        {
          assetId: 'pump',
          name: 'Feed pump',
          equipmentType: 'Pump',
          status: 'active',
          consequence: null,
          likelihood: null,
          riskScore: null,
          assessedAt: null,
        },
      ],
    },
  };
  render(<CriticalitySection report={report} />);
  const matrix = screen.getByRole('table', {
    name: 'Risk matrix: assets by likelihood and consequence',
  });
  const rows = within(matrix).getAllByRole('row');
  // The most likely row is drawn first, as on paper.
  expect(within(rows[1]).getByRole('rowheader')).toHaveTextContent(
    'Likelihood 5'
  );
  expect(within(rows[3]).getAllByRole('cell')[4]).toHaveTextContent(
    '1 asset, class A'
  );
  expect(within(rows[5]).getAllByRole('cell')[4]).toHaveTextContent(
    '0 assets, class C'
  );
  const classA = screen.getByRole('region', {
    name: 'Class A: risk 15 and above, high priority',
  });
  expect(
    within(classA).getByText(
      'Boiler 1 (Boiler): risk 15, consequence 5 × likelihood 3'
    )
  ).toBeInTheDocument();
  expect(
    within(
      screen.getByRole('region', {
        name: 'Class B: risk 8 to 14, medium priority',
      })
    ).getByText('None.')
  ).toBeInTheDocument();
  const unassessed = screen.getByRole('region', { name: 'Not assessed' });
  expect(
    within(unassessed).getByText('Not assessed (101)')
  ).toBeInTheDocument();
  expect(within(unassessed).getByText('Feed pump (Pump)')).toBeInTheDocument();
  expect(
    within(unassessed).getByText(/Showing the 1 highest/)
  ).toBeInTheDocument();
});

it('leaves out the empty matrix until an asset is assessed', () => {
  const empty = (riskClass: 'A' | 'B' | 'C') => ({
    riskClass,
    minimumRisk: { A: 15, B: 8, C: 1 }[riskClass],
    defaultPriority: classPriorityOf[riskClass],
    assets: 0,
    items: [],
    truncated: false,
  });
  render(
    <CriticalitySection
      report={{
        matrix: [],
        classes: [empty('A'), empty('B'), empty('C')],
        unassessed: { assets: 0, items: [], truncated: false },
      }}
    />
  );
  expect(screen.queryByRole('table')).toBeNull();
  expect(
    screen.getByText('No asset is assessed yet, so the risk matrix is empty.')
  ).toBeInTheDocument();
});

it('renders nothing before the snapshot arrives', () => {
  const { container } = render(<CriticalitySection report={null} />);
  expect(container).toBeEmptyDOMElement();
});
