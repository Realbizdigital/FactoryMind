'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import { csvText, IMPORT_CSV_LIMIT } from '@/lib/csv';
import type { ImportIssue, ImportReport } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { downloadCsv } from '../reports-export';
import type { Perform } from './types';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
export type ImportKind = ImportReport['kind'];
const KINDS = {
  assets: {
    label: 'Assets',
    key: 'Asset path',
    nouns: ['asset', 'assets'],
    columns:
      'name, equipment_type, location, status and parent, a path such as "Plant / Line 1"',
    matching:
      'Rows update the asset with the same name under the same parent and create the rest, parents first.',
  },
  parts: {
    label: 'Spare parts',
    key: 'SKU',
    nouns: ['part', 'parts'],
    columns:
      'sku, name, unit, unit_cost, initial_quantity, reorder_point, reorder_quantity and location',
    matching:
      'Rows update the part with the same SKU and create the rest; initial_quantity is the opening stock of a new part.',
  },
} as const;
const RESULTS = {
  create: 'Create',
  update: 'Update',
  unchanged: 'No change',
  invalid: 'Has issues',
} as const;
const plural = (count: number, [one, many]: readonly [string, string]) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
const issueText = (issue: ImportIssue) =>
  (issue.field ? `${issue.field}: ` : '') + issue.message;

/**
 * Register assets or spare parts from a spreadsheet: paste or upload CSV, preview the
 * dry run with every issue next to its row, then apply exactly the previewed plan.
 */
export function CsvImportSection({
  kinds,
  busy,
  perform,
}: {
  /** What the signed-in role may import. */
  kinds: ImportKind[];
  busy: boolean;
  perform: Perform;
}) {
  const [chosen, setChosen] = useState<ImportKind>(kinds[0]);
  const [csv, setCsv] = useState('');
  const [report, setReport] = useState<ImportReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  // The role arrives with the workspace, after the first render.
  const kind = kinds.includes(chosen) ? chosen : kinds[0];
  const details = KINDS[kind];
  const edit = (next: { kind?: ImportKind; csv?: string }) => {
    revision.current++;
    if (next.kind) setChosen(next.kind);
    if (next.csv !== undefined) setCsv(next.csv);
    setReport(null);
    setLoading(false);
    setError('');
  };

  const preview = async () => {
    if (csv.length > IMPORT_CSV_LIMIT) {
      setError(
        `The CSV text is longer than ${IMPORT_CSV_LIMIT.toLocaleString()} characters. Split it into files of up to 1,000 rows.`
      );
      return;
    }
    const current = ++revision.current;
    setLoading(true);
    setError('');
    setReport(null);
    try {
      const result = await apiRequest<ImportReport>(`/imports/${kind}`, {
        method: 'POST',
        body: JSON.stringify({ csv, dryRun: true }),
      });
      if (current === revision.current) setReport(result);
    } catch (cause) {
      if (current === revision.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The import preview could not be loaded.'
        );
    } finally {
      if (current === revision.current) setLoading(false);
    }
  };

  const apply = (planned: ImportReport) =>
    perform(
      async () => {
        try {
          const result = await apiRequest<ImportReport>(`/imports/${kind}`, {
            method: 'POST',
            body: JSON.stringify({
              csv,
              dryRun: false,
              planHash: planned.planHash,
            }),
          });
          edit({ csv: '' });
          if (file.current) file.current.value = '';
          return result;
        } catch (cause) {
          // Show what the file would do now, next to the reason it was refused.
          if (
            cause instanceof BackendRequestError &&
            (cause.code === 'PLAN_CHANGED' || cause.code === 'IMPORT_INVALID')
          )
            void preview();
          throw cause;
        }
      },
      (result) => {
        const { summary } = result as ImportReport;
        return `Import applied: ${plural(summary.create, details.nouns)} created, ${summary.update.toLocaleString()} updated, ${summary.unchanged.toLocaleString()} unchanged.`;
      }
    );

  const exportIssues = (current: ImportReport) => {
    const keys = new Map(current.rows.map((row) => [row.row, row.key]));
    const saved = downloadCsv(
      csvText([
        ['row', 'column', details.key, 'issue'],
        ...current.issues.map((issue) => [
          issue.row ?? '',
          issue.field ?? '',
          issue.row === null ? '' : (keys.get(issue.row) ?? ''),
          issue.message,
        ]),
      ]),
      `factorymind-${kind}-import-issues.csv`
    );
    if (!saved) setError('This browser could not save the issue list.');
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import from a spreadsheet</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Save the sheet as CSV with a header row naming the columns, as the
          template does, then preview: nothing changes until you apply. Blank
          cells keep what is stored. Up to 1,000 rows per file.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="import-kind">Records to import</Label>
            <select
              id="import-kind"
              className={selectClass}
              value={kind}
              onChange={(event) =>
                edit({ kind: event.target.value as ImportKind })
              }
            >
              {kinds.map((option) => (
                <option key={option} value={option}>
                  {KINDS[option].label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="import-file">CSV file to import</Label>
            <Input
              id="import-file"
              ref={file}
              type="file"
              accept=".csv,text/csv"
              onChange={async (event) => {
                const chosenFile = event.target.files?.[0];
                if (chosenFile) edit({ csv: await chosenFile.text() });
              }}
            />
          </div>
        </div>
        <p className="text-sm">
          Columns: {details.columns}. {details.matching}{' '}
          <a
            href={`/api/v1/imports/${kind}/template`}
            download={`factorymind-${kind}-template.csv`}
            className="underline"
          >
            Download the {details.nouns[0]} template
          </a>
        </p>
        <div>
          <Label htmlFor="import-csv">CSV text to import</Label>
          <Textarea
            id="import-csv"
            rows={6}
            className="font-mono"
            value={csv}
            onChange={(event) => edit({ csv: event.target.value })}
          />
        </div>
        <Button
          disabled={busy || loading || !csv.trim()}
          onClick={() => void preview()}
        >
          {loading ? 'Checking...' : 'Preview import'}
        </Button>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <ImportPreview
            report={report}
            keyLabel={details.key}
            busy={busy}
            onApply={() => apply(report)}
            onExportIssues={() => exportIssues(report)}
          />
        )}
      </CardContent>
    </Card>
  );
}

function ImportPreview({
  report,
  keyLabel,
  busy,
  onApply,
  onExportIssues,
}: {
  report: ImportReport;
  keyLabel: string;
  busy: boolean;
  onApply: () => void;
  onExportIssues: () => void;
}) {
  const { summary } = report;
  const byRow = new Map<number, ImportIssue[]>();
  for (const issue of report.issues)
    if (issue.row !== null && issue.row > 1)
      byRow.set(issue.row, [...(byRow.get(issue.row) ?? []), issue]);
  const fileIssues = report.issues.filter(
    (issue) => issue.row === null || issue.row === 1
  );
  const changes = summary.create + summary.update;
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {plural(summary.rows, ['row', 'rows'])}:{' '}
        {summary.create.toLocaleString()} to create,{' '}
        {summary.update.toLocaleString()} to update,{' '}
        {summary.unchanged.toLocaleString()} unchanged,{' '}
        {summary.invalid.toLocaleString()} with issues.
      </p>
      {fileIssues.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
          {fileIssues.map((issue, index) => (
            <li key={index}>
              {issue.row === 1 ? 'Header row: ' : ''}
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
      {summary.issues > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm">
            Nothing can be imported while the file has{' '}
            {plural(summary.issues, ['issue', 'issues'])}. Fix the highlighted
            rows in the sheet and preview again.
            {summary.issues > report.issues.length &&
              ` The first ${report.issues.length} are listed.`}
          </p>
          <Button variant="outline" size="sm" onClick={onExportIssues}>
            Download issues as CSV
          </Button>
        </div>
      )}
      {report.rows.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left">Import preview</caption>
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">{keyLabel}</th>
                <th scope="col">Result</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr
                  key={row.row}
                  className={
                    row.action === 'invalid'
                      ? 'border-t bg-destructive/10'
                      : 'border-t'
                  }
                >
                  <td className="py-1 pr-2">{row.row}</td>
                  <td className="break-words pr-2">{row.key}</td>
                  <td className="pr-2">{RESULTS[row.action]}</td>
                  <td className="break-words">
                    {row.action === 'update'
                      ? `Changes ${row.changes.join(', ')}`
                      : (byRow.get(row.row) ?? []).map(issueText).join('; ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {report.planHash &&
        (changes > 0 ? (
          <Button disabled={busy} onClick={onApply}>
            Apply import
          </Button>
        ) : (
          <p className="text-sm">
            Nothing to change: every row matches what is stored.
          </p>
        ))}
    </div>
  );
}
