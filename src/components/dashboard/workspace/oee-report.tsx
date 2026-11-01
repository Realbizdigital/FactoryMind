'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, OeeReport } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const percent = (value: number | null) =>
  value === null ? 'N/A' : value.toLocaleString() + '%';
const minutes = (value: number) => value.toLocaleString() + ' min';

export function OeeReportSection({ assets }: { assets: Asset[] }) {
  const [days, setDays] = useState('30');
  const [assetId, setAssetId] = useState('');
  const [report, setReport] = useState<OeeReport | null>(null);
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
  const overall = report?.overall;
  return (
    <Card>
      <CardHeader>
        <CardTitle>OEE and loss analysis</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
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
              const result = await apiRequest<OeeReport>(`/oee?${params}`);
              if (current === revision.current) setReport(result);
            } catch (cause) {
              if (current === revision.current)
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'OEE could not be loaded.'
                );
            } finally {
              if (current === revision.current) setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="oee-range">OEE window</Label>
            <select
              id="oee-range"
              className={selectClass}
              value={days}
              onChange={(event) => {
                change();
                setDays(event.target.value);
              }}
            >
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
          </div>
          <div>
            <Label htmlFor="oee-asset">OEE scope</Label>
            <select
              id="oee-asset"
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
            Calculate OEE
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && overall && (
          <div className="space-y-4">
            <p role="status">
              {report.runCount} run{report.runCount === 1 ? '' : 's'}:{' '}
              {overall.goodCount.toLocaleString()} good of{' '}
              {overall.totalCount.toLocaleString()} units in{' '}
              {minutes(overall.plannedMinutes)} planned.
            </p>
            <div className="grid gap-3 sm:grid-cols-4">
              {(
                [
                  ['OEE', overall.oeePercent],
                  ['Availability', overall.availabilityPercent],
                  ['Performance', overall.performancePercent],
                  ['Quality', overall.qualityPercent],
                ] as [string, number | null][]
              ).map(([label, value]) => (
                <div key={label} className="rounded border p-3">
                  <p className="text-sm text-muted-foreground">{label}</p>
                  <p className="text-xl font-semibold">{percent(value)}</p>
                </div>
              ))}
            </div>
            <p className="text-sm">
              Lost time: {minutes(overall.losses.availabilityMinutes)} stopped,{' '}
              {minutes(overall.losses.performanceMinutes)} running slower than
              ideal, {minutes(overall.losses.qualityMinutes)} spent on rejected
              units; {minutes(overall.fullyProductiveMinutes)} fully productive.
            </p>
            {report.downtime.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="py-2 text-left">
                    Downtime by reason, largest first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Reason</th>
                      <th scope="col">Minutes</th>
                      <th scope="col">Share</th>
                      <th scope="col">Cumulative</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.downtime.map((item) => (
                      <tr key={item.reason} className="border-t">
                        <th scope="row" className="py-2 font-normal">
                          {item.reason}
                        </th>
                        <td>{item.minutes.toLocaleString()}</td>
                        <td>{item.percent}%</td>
                        <td>{item.cumulativePercent}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {report.assets.length > 1 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="py-2 text-left">
                    OEE by asset, lowest first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Asset</th>
                      <th scope="col">Runs</th>
                      <th scope="col">OEE</th>
                      <th scope="col">Availability</th>
                      <th scope="col">Performance</th>
                      <th scope="col">Quality</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.assets.map((item) => (
                      <tr key={item.assetId} className="border-t">
                        <th scope="row" className="py-2 font-normal">
                          {item.name}
                        </th>
                        <td>{item.runCount}</td>
                        <td>{percent(item.oeePercent)}</td>
                        <td>{percent(item.availabilityPercent)}</td>
                        <td>{percent(item.performancePercent)}</td>
                        <td>{percent(item.qualityPercent)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!report.runCount && (
              <p>No production runs started in this window.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
