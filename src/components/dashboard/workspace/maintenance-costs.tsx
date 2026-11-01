'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, MaintenanceCostReport } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const amount = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const typeLabels: Record<string, string> = {
  corrective: 'Corrective',
  preventive: 'Preventive',
  inspection: 'Inspection',
  unclassified: 'Unclassified',
};

export function MaintenanceCostsSection({ assets }: { assets: Asset[] }) {
  const [days, setDays] = useState('90');
  const [assetId, setAssetId] = useState('');
  const [report, setReport] = useState<MaintenanceCostReport | null>(null);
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
  return (
    <Card>
      <CardHeader>
        <CardTitle>Maintenance cost</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Parts booked to work orders (net of returns) and labor performed in
          the window, at recorded costs and rates.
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
              const result = await apiRequest<MaintenanceCostReport>(
                `/maintenance-costs?${params}`
              );
              if (current === revision.current) setReport(result);
            } catch (cause) {
              if (current === revision.current)
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'Costs could not be loaded.'
                );
            } finally {
              if (current === revision.current) setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="cost-range">Cost window</Label>
            <select
              id="cost-range"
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
            <Label htmlFor="cost-asset">Cost scope</Label>
            <select
              id="cost-asset"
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
            Calculate cost
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <div className="space-y-3">
            <p role="status">
              Total {amount(report.totals.totalCost)}: parts{' '}
              {amount(report.totals.partsCost)}, labor{' '}
              {amount(report.totals.laborCost)} for{' '}
              {amount(report.totals.laborHours)} hours.
            </p>
            {report.byType.length > 0 && (
              <p className="text-sm">
                By type:{' '}
                {report.byType
                  .map(
                    (item) =>
                      `${typeLabels[item.maintenanceType] ?? item.maintenanceType} ${amount(item.totalCost)}`
                  )
                  .join('; ')}
                .
              </p>
            )}
            {report.byAsset.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="py-2 text-left">
                    Cost by asset, highest first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Asset</th>
                      <th scope="col">Parts</th>
                      <th scope="col">Labor hours</th>
                      <th scope="col">Labor</th>
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byAsset.map((item, index) => (
                      <tr key={index} className="border-t">
                        <th scope="row" className="py-2 font-normal">
                          {item.name}
                        </th>
                        <td>{amount(item.partsCost)}</td>
                        <td>{amount(item.laborHours)}</td>
                        <td>{amount(item.laborCost)}</td>
                        <td>{amount(item.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>No parts or labor were booked in this window.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
