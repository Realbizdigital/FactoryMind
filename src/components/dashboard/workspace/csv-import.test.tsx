import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { CsvImportSection } from './csv-import';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type { ImportReport } from '@/server/operations';
import type { Perform } from './types';
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  apiRequest: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const CSV = 'name,equipment_type,parent\nPress 3,Press,Line 1\n';
const valid: ImportReport = {
  kind: 'assets',
  dryRun: true,
  applied: false,
  summary: {
    rows: 3,
    create: 1,
    update: 1,
    unchanged: 1,
    invalid: 0,
    issues: 0,
  },
  rows: [
    { row: 2, key: 'Line 1 / Press 3', action: 'create', changes: [] },
    {
      row: 3,
      key: 'Line 1',
      action: 'update',
      changes: ['location', 'status'],
    },
    { row: 4, key: 'Plant', action: 'unchanged', changes: [] },
  ],
  issues: [],
  planHash: 'a'.repeat(64),
};
const invalid: ImportReport = {
  ...valid,
  summary: { ...valid.summary, create: 0, invalid: 1, issues: 3 },
  rows: [
    { row: 2, key: '=HYPERLINK("x")', action: 'invalid', changes: [] },
    ...valid.rows.slice(1),
  ],
  issues: [
    { row: 1, field: null, message: 'Unknown column "Kind".' },
    { row: 2, field: 'status', message: 'Use active or retired.' },
    { row: 2, field: 'parent', message: '"Nowhere" is not in the registry.' },
  ],
  planHash: null,
};
/** Render the panel with a perform that records the message it would show. */
function setup(kinds: ('assets' | 'parts')[] = ['assets', 'parts']) {
  const outcome = { message: '' };
  const perform: Perform = async (run, success) => {
    try {
      const result = await run();
      outcome.message =
        typeof success === 'function' ? success(result) : success;
    } catch (cause) {
      outcome.message = (cause as Error).message;
    }
  };
  render(<CsvImportSection kinds={kinds} busy={false} perform={perform} />);
  return outcome;
}
const paste = (text: string) =>
  fireEvent.change(screen.getByLabelText('CSV text to import'), {
    target: { value: text },
  });

it('previews pasted CSV and applies exactly the previewed plan', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(valid)
    .mockResolvedValueOnce({
      ...valid,
      dryRun: false,
      applied: true,
    });
  const perform = setup();
  expect(screen.getByRole('button', { name: 'Preview import' })).toBeDisabled();
  paste(CSV);
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  const table = await screen.findByRole('table', { name: 'Import preview' });
  expect(apiRequest).toHaveBeenCalledWith('/imports/assets', {
    method: 'POST',
    body: JSON.stringify({ csv: CSV, dryRun: true }),
  });
  expect(
    screen.getByText(
      '3 rows: 1 to create, 1 to update, 1 unchanged, 0 with issues.'
    )
  ).toBeInTheDocument();
  expect(
    within(table)
      .getAllByRole('row')
      .map((row) => row.textContent)
  ).toEqual([
    'RowAsset pathResultDetails',
    '2Line 1 / Press 3Create',
    '3Line 1UpdateChanges location, status',
    '4PlantNo change',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Apply import' }));
  await waitFor(() =>
    expect(perform.message).toBe(
      'Import applied: 1 asset created, 1 updated, 1 unchanged.'
    )
  );
  expect(apiRequest).toHaveBeenLastCalledWith('/imports/assets', {
    method: 'POST',
    body: JSON.stringify({ csv: CSV, dryRun: false, planHash: valid.planHash }),
  });
  // The applied file is cleared so it cannot be applied twice.
  expect(screen.getByLabelText('CSV text to import')).toHaveValue('');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('highlights rows with issues and exports them with formulas neutralized', async () => {
  vi.mocked(apiRequest).mockResolvedValue(invalid);
  let saved: Blob | undefined;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    saved = blob as Blob;
    return 'blob:issues';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  setup();
  paste(CSV);
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  const flagged = (await screen.findByText('=HYPERLINK("x")')).closest('tr')!;
  expect(flagged).toHaveClass('bg-destructive/10');
  expect(flagged).toHaveTextContent(
    'Has issuesstatus: Use active or retired.; parent: "Nowhere" is not in the registry.'
  );
  expect(
    screen.getByText('Header row: Unknown column "Kind".')
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Apply import' })
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Download issues as CSV' })
  );
  expect(click).toHaveBeenCalled();
  // Blob.text() would drop the byte-order mark, so read the bytes.
  expect(Buffer.from(await saved!.arrayBuffer()).toString('utf8')).toBe(
    '\uFEFF' +
      [
        '"row","column","Asset path","issue"',
        '"1","","","Unknown column ""Kind""."',
        '"2","status","\'=HYPERLINK(""x"")","Use active or retired."',
        '"2","parent","\'=HYPERLINK(""x"")","""Nowhere"" is not in the registry."',
      ].join('\r\n')
  );
});

it('reads an uploaded file, and edits discard a stale preview', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...valid, kind: 'parts' });
  setup();
  fireEvent.change(screen.getByLabelText('Records to import'), {
    target: { value: 'parts' },
  });
  expect(
    screen.getByRole('link', { name: 'Download the part template' })
  ).toHaveAttribute('href', '/api/v1/imports/parts/template');
  const upload = new File(['sku,name\nB-1,Bearing\n'], 'parts.csv', {
    type: 'text/csv',
  });
  fireEvent.change(screen.getByLabelText('CSV file to import'), {
    target: { files: [upload] },
  });
  await waitFor(() =>
    expect(screen.getByLabelText('CSV text to import')).toHaveValue(
      'sku,name\nB-1,Bearing\n'
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledWith('/imports/parts', {
    method: 'POST',
    body: JSON.stringify({ csv: 'sku,name\nB-1,Bearing\n', dryRun: true }),
  });
  paste('sku,name\nB-2,Seal\n');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('previews again when the plan changed before it was applied', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(valid)
    .mockRejectedValueOnce(
      new BackendRequestError(
        'The assets changed since the dry run.',
        409,
        'request',
        'PLAN_CHANGED'
      )
    )
    .mockResolvedValueOnce({
      ...valid,
      summary: { ...valid.summary, create: 0, update: 0, unchanged: 3 },
      rows: valid.rows.map((row) => ({
        ...row,
        action: 'unchanged' as const,
        changes: [],
      })),
    });
  const perform = setup();
  paste(CSV);
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Apply import' }));
  expect(
    await screen.findByText(
      'Nothing to change: every row matches what is stored.'
    )
  ).toBeInTheDocument();
  expect(perform.message).toBe('The assets changed since the dry run.');
  expect(apiRequest).toHaveBeenCalledTimes(3);
});

it('reports failed previews and text too long to import without sending it', async () => {
  vi.mocked(apiRequest).mockRejectedValue(
    new Error('Check the request fields.')
  );
  setup(['parts']);
  expect(
    Array.from(
      (screen.getByLabelText('Records to import') as HTMLSelectElement).options
    ).map((option) => option.text)
  ).toEqual(['Spare parts']);
  paste('sku\nB-1');
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Check the request fields.'
  );
  paste('x'.repeat(500001));
  fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The CSV text is longer than 500,000 characters. Split it into files of up to 1,000 rows.'
  );
  expect(apiRequest).toHaveBeenCalledTimes(1);
});
