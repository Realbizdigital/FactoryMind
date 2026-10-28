'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { TelemetrySummary } from '@/server/telemetry-summary';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Line,
  LineChart,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
export function TelemetryAnalytics({ assetId }: { assetId: string }) {
  const [metric, setMetric] = useState('temperature_celsius');
  const [days, setDays] = useState('1');
  const [summary, setSummary] = useState<TelemetrySummary | null>(null);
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
    setSummary(null);
    setBusy(false);
    setError('');
  };
  return (
    <section className="space-y-4 rounded border p-4">
      <h3 className="font-semibold">Recorded telemetry trends</h3>
      <p className="text-sm text-muted-foreground">
        Summaries use stored readings for one metric. Empty periods are omitted,
        not treated as zero. Units follow your metric names.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const current = ++revision.current;
          setBusy(true);
          setError('');
          setSummary(null);
          const until = new Date();
          const since = new Date(until.getTime() - Number(days) * 86400000);
          const params = new URLSearchParams({
            metric,
            since: since.toISOString(),
            until: until.toISOString(),
            bucket: Number(days) > 7 ? 'day' : 'hour',
          });
          try {
            const result = await apiRequest<TelemetrySummary>(
              `/assets/${assetId}/telemetry/summary?${params}`
            );
            if (current === revision.current) setSummary(result);
          } catch (cause) {
            if (current === revision.current)
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Summary could not be loaded.'
              );
          } finally {
            if (current === revision.current) setBusy(false);
          }
        }}
      >
        <div className="flex-1">
          <Label htmlFor="summary-metric">Metric name</Label>
          <Input
            id="summary-metric"
            value={metric}
            maxLength={64}
            required
            onChange={(event) => {
              change();
              setMetric(event.target.value);
            }}
          />
        </div>
        <div>
          <Label htmlFor="summary-range">Time range</Label>
          <select
            id="summary-range"
            className="w-full rounded-md border bg-background p-2 text-sm"
            value={days}
            onChange={(event) => {
              change();
              setDays(event.target.value);
            }}
          >
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </div>
        <Button disabled={busy || !metric.trim()}>Load summary</Button>
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {summary && (
        <>
          <p role="status">
            {summary.totals.count} readings for {summary.metric}. Mean:{' '}
            {summary.totals.average === null
              ? 'N/A'
              : summary.totals.average.toLocaleString()}
            ; min: {summary.totals.min ?? 'N/A'}; max:{' '}
            {summary.totals.max ?? 'N/A'}.
          </p>
          {summary.buckets.length ? (
            <>
              <div className="h-56 w-full" aria-hidden="true">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={summary.buckets}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis
                      dataKey="start"
                      tickFormatter={(value) =>
                        new Date(value).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          ...(summary.bucket === 'hour'
                            ? { hour: '2-digit' }
                            : {}),
                        })
                      }
                    />
                    <YAxis />
                    <Tooltip
                      labelFormatter={(value) =>
                        new Date(String(value)).toLocaleString()
                      }
                    />
                    <Line
                      type="linear"
                      dataKey="average"
                      name="Mean reading"
                      stroke="hsl(var(--primary))"
                      connectNulls={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-left text-sm">
                  <caption className="py-2 text-left">
                    Observed {summary.bucket} buckets (UTC)
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Start</th>
                      <th scope="col">Readings</th>
                      <th scope="col">Minimum</th>
                      <th scope="col">Maximum</th>
                      <th scope="col">Mean</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.buckets.map((bucket) => (
                      <tr key={bucket.start} className="border-t">
                        <th scope="row" className="py-2 font-normal">
                          {bucket.start}
                        </th>
                        <td>{bucket.count}</td>
                        <td>{bucket.min}</td>
                        <td>{bucket.max}</td>
                        <td>{bucket.average.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p>No matching stored readings for this metric and time range.</p>
          )}
        </>
      )}
    </section>
  );
}
