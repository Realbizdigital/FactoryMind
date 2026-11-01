'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, failurePareto } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

type Report = ReturnType<typeof failurePareto>;
const groupings = {
  problem: 'Failure mode',
  cause: 'Cause',
  remedy: 'Remedy',
  asset: 'Asset (bad actors)',
} as const;
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';

/** Which failure modes, causes or assets drive most corrective work. */
export function FailureParetoSection({ assets }: { assets: Asset[] }) {
  const [by, setBy] = useState<keyof typeof groupings>('problem');
  const [days, setDays] = useState('90');
  const [assetId, setAssetId] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const change = () => {
    revision.current++;
    setReport(null);
    setError('');
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Failure Pareto</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Completed corrective work, ranked by how often each failure mode,
          cause, remedy or asset occurs, with the downtime and cost it brought.
          Fix the few groups that make up 80% of failures first.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const current = ++revision.current;
            setBusy(true);
            setError('');
            const until = new Date();
            const params = new URLSearchParams({
              by,
              since: new Date(
                until.getTime() - Number(days) * 86400000
              ).toISOString(),
              until: until.toISOString(),
              ...(assetId ? { assetId } : {}),
            });
            try {
              const result = await apiRequest<Report>(
                '/reliability/pareto?' + params
              );
              if (current === revision.current) setReport(result);
            } catch (cause) {
              if (current === revision.current)
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'The Pareto report could not load.'
                );
            } finally {
              if (current === revision.current) setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="pareto-by">Group failures by</Label>
            <select
              id="pareto-by"
              className={selectClass}
              value={by}
              onChange={(event) => {
                setBy(event.target.value as keyof typeof groupings);
                change();
              }}
            >
              {Object.entries(groupings).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="pareto-days">Window</Label>
            <select
              id="pareto-days"
              className={selectClass}
              value={days}
              onChange={(event) => {
                setDays(event.target.value);
                change();
              }}
            >
              {['30', '90', '180', '365'].map((value) => (
                <option key={value} value={value}>
                  Last {value} days
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="pareto-asset">Pareto asset</Label>
            <select
              id="pareto-asset"
              className={selectClass}
              value={assetId}
              onChange={(event) => {
                setAssetId(event.target.value);
                change();
              }}
            >
              <option value="">All assets</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <Button className="self-end" disabled={busy}>
            {busy ? 'Ranking...' : 'Rank failures'}
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <div className="space-y-3">
            <p className="text-sm">
              {report.totals.failures} failures, {report.totals.downtimeMinutes}{' '}
              min downtime, cost {report.totals.cost.toLocaleString()}.{' '}
              {report.totals.failures > 0 &&
                `${report.vitalFew} group(s) cause 80% of failures. ${report.totals.codedPercent}% have a problem code.`}
            </p>
            {report.totals.failures > 0 && report.totals.codedPercent < 80 && (
              <p role="note" className="text-sm">
                Fewer than 80% of failures are coded, so this ranking may hide
                the real pattern. Record problem codes when closing corrective
                work.
              </p>
            )}
            {report.rows.length > 0 && (
              <table className="w-full text-sm">
                <caption className="sr-only">
                  Failures by {groupings[report.by].toLowerCase()}
                </caption>
                <thead>
                  <tr className="text-left">
                    <th>{groupings[report.by]}</th>
                    <th>Failures</th>
                    <th>Share</th>
                    <th>Downtime (min)</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row, index) => (
                    <tr key={row.key ?? 'none'}>
                      <td>
                        <span
                          aria-hidden
                          className={`mr-2 inline-block h-2 rounded ${index < report.vitalFew ? 'bg-primary' : 'bg-muted-foreground/40'}`}
                          style={{ width: `${Math.max(4, row.share)}px` }}
                        />
                        {row.key && report.by !== 'asset'
                          ? `${row.key} - ${row.label}`
                          : row.label}
                      </td>
                      <td>{row.failures}</td>
                      <td>
                        {row.share}% (cumulative {row.cumulativeShare}%)
                      </td>
                      <td>{row.downtimeMinutes}</td>
                      <td>{row.cost.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {report.truncated && (
              <p className="text-xs text-muted-foreground">
                Only the top groups are shown.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
