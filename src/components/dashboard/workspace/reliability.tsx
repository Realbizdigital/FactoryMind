'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, ReliabilityReport } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const show = (value: number | null, unit = '') =>
  value === null ? 'N/A' : value.toLocaleString() + unit;
export function ReliabilitySection({ assets }: { assets: Asset[] }) {
  const [days, setDays] = useState('90');
  const [assetId, setAssetId] = useState('');
  const [report, setReport] = useState<ReliabilityReport | null>(null);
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
    setBusy(false);
    setError('');
  };
  const cards: [string, string][] = report
    ? [
        ['Failures (corrective orders)', show(report.corrective.failures)],
        ['Mean time to repair', show(report.corrective.mttrHours, ' h')],
        ['Mean time between failures', show(report.corrective.mtbfHours, ' h')],
        [
          'Estimated availability',
          show(report.corrective.availabilityPercent, '%'),
        ],
        [
          'Preventive on-time completion',
          show(report.preventive.compliancePercent, '%'),
        ],
        ['Planned work share', show(report.plannedWorkPercent, '%')],
        ['Mean response time', show(report.meanResponseHours, ' h')],
        ['Active backlog', show(report.backlog.active)],
        ['Oldest active order age', show(report.backlog.oldestAgeHours, ' h')],
      ]
    : [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Maintenance reliability</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Calculated from recorded work orders: corrective orders count as
          failures and repair time runs from start to completion. Availability
          assumes assets run throughout their registered time in the window; it
          is not measured machine uptime.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const current = ++revision.current;
            setBusy(true);
            setError('');
            setReport(null);
            const until = new Date();
            const params = new URLSearchParams({
              since: new Date(
                until.getTime() - Number(days) * 86400000
              ).toISOString(),
              until: until.toISOString(),
            });
            if (assetId) params.set('assetId', assetId);
            try {
              const result = await apiRequest<ReliabilityReport>(
                `/reliability?${params}`
              );
              if (current === revision.current) setReport(result);
            } catch (cause) {
              if (current === revision.current)
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'Reliability could not be loaded.'
                );
            } finally {
              if (current === revision.current) setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="reliability-range">Reliability window</Label>
            <select
              id="reliability-range"
              className={selectClass}
              value={days}
              onChange={(event) => {
                change();
                setDays(event.target.value);
              }}
            >
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last 365 days</option>
            </select>
          </div>
          <div>
            <Label htmlFor="reliability-asset">Reliability scope</Label>
            <select
              id="reliability-asset"
              className={selectClass}
              value={assetId}
              onChange={(event) => {
                change();
                setAssetId(event.target.value);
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
            Calculate reliability
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {cards.map(([label, value]) => (
                <div key={label} className="rounded border p-3">
                  <p className="text-sm text-muted-foreground">{label}</p>
                  <p className="text-xl font-semibold">{value}</p>
                </div>
              ))}
            </div>
            {report.unclassifiedCompleted > 0 && (
              <p className="text-sm">
                {report.unclassifiedCompleted} completed work order
                {report.unclassifiedCompleted === 1 ? ' has' : 's have'} no
                maintenance type and are left out of failure and planned-work
                figures.
              </p>
            )}
            {report.assets.length > 0 && (
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-left text-sm">
                  <caption className="py-2 text-left">
                    Assets with failures, most first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Asset</th>
                      <th scope="col">Failures</th>
                      <th scope="col">MTBF (h)</th>
                      <th scope="col">MTTR (h)</th>
                      <th scope="col">Availability</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.assets.map((item) => (
                      <tr key={item.assetId} className="border-t">
                        <th scope="row" className="py-2 font-normal">
                          {item.name}
                        </th>
                        <td>{item.failures}</td>
                        <td>{show(item.mtbfHours)}</td>
                        <td>{show(item.mttrHours)}</td>
                        <td>{show(item.availabilityPercent, '%')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
