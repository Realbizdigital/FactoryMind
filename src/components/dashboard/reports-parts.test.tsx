import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AnalysisRecord } from '@/lib/analysis-history';
import { downloadReportsCsv } from './reports-export';
import { ReportCard } from './report-card';
import { emptyFilters, ReportFilters } from './reports-filters';
import { ReportsDeleteDialog } from './reports-delete-dialog';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const record: AnalysisRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: '2026-10-01T08:00:00.000Z',
  kind: 'planning',
  title: 'Line plan',
  summary: 'Bottleneck at painting',
  status: 'reviewed',
  metrics: { throughput: 104.2, goodUnits: 1667 },
};

it('downloads CSV with a byte-order mark and releases the object URL', async () => {
  const blobs: Blob[] = [];
  let release: (() => void) | undefined;
  const environment = {
    URL: {
      createObjectURL: vi.fn((blob: Blob) => {
        blobs.push(blob);
        return 'blob:reports';
      }),
      revokeObjectURL: vi.fn(),
    } as unknown as typeof URL,
    document,
    setTimeout: ((run: () => void, delay: number) => {
      expect(delay).toBe(1000);
      release = run;
    }) as unknown as typeof setTimeout,
  };
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  expect(downloadReportsCsv([record], 'plans.csv', environment)).toBe(true);
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.instances[0]).toMatchObject({ download: 'plans.csv' });
  const bytes = await new Promise<Uint8Array>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blobs[0]);
  });
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const text = new TextDecoder().decode(bytes);
  expect(text).toContain('Line plan');
  expect(environment.URL.revokeObjectURL).not.toHaveBeenCalled();
  release!();
  expect(environment.URL.revokeObjectURL).toHaveBeenCalledWith('blob:reports');
  expect(
    downloadReportsCsv([record], 'x.csv', {
      ...environment,
      URL: {
        createObjectURL: () => {
          throw new Error('blocked');
        },
      } as unknown as typeof URL,
    })
  ).toBe(false);
});

it('renders a report card with labelled metrics and review controls', () => {
  const toggle = vi.fn();
  const remove = vi.fn();
  render(
    <ReportCard
      record={record}
      readOnly={false}
      onToggleReview={toggle}
      onDelete={remove}
    />
  );
  expect(screen.getByText('Reviewed')).toBeInTheDocument();
  expect(screen.getByText('Predicted throughput')).toBeInTheDocument();
  expect(screen.getByText('Planned good units').nextSibling).toHaveTextContent(
    '1,667'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reopen review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete report' }));
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
  cleanup();
  render(
    <ReportCard
      record={{ ...record, status: 'new' }}
      readOnly
      onToggleReview={toggle}
      onDelete={remove}
    />
  );
  expect(screen.getByText('Awaiting review')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('merges each filter change and resets to empty filters', () => {
  const change = vi.fn();
  const filters = { ...emptyFilters, search: 'pump' };
  render(<ReportFilters filters={filters} onChange={change} />);
  const cases: [string, string, keyof typeof filters][] = [
    ['Search reports', 'kiln', 'search'],
    ['Analysis type', 'planning', 'kind'],
    ['Review status', 'reviewed', 'status'],
    ['From date (UTC)', '2026-10-01', 'since'],
    ['Through date (UTC)', '2026-10-31', 'until'],
  ];
  for (const [label, value, key] of cases) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(change).toHaveBeenLastCalledWith({ ...filters, [key]: value });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
  expect(change).toHaveBeenLastCalledWith(emptyFilters);
});

it('names the scope of a pending deletion and reports the confirmed target', () => {
  const confirm = vi.fn();
  render(
    <ReportsDeleteDialog pending="all" onCancel={vi.fn()} onConfirm={confirm} />
  );
  expect(screen.getByText('Clear all saved reports?')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
  expect(confirm).toHaveBeenCalledWith('all');
});
