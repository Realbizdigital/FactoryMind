'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { TelemetryAnomalies } from '@/server/telemetry-anomalies';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const methods: Record<TelemetryAnomalies['baseline']['method'], string> = {
  mad: 'median absolute deviation',
  'mean-absolute-deviation': 'mean absolute deviation',
  constant: 'identical readings',
  insufficient: 'too few readings',
};
const format = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 3 });
export function TelemetryAnomalyPanel({ assetId }: { assetId: string }) {
  const [metric, setMetric] = useState('temperature_celsius');
  const [days, setDays] = useState('7');
  const [cutoff, setCutoff] = useState('3.5');
  const [projectTo, setProjectTo] = useState('');
  const [result, setResult] = useState<TelemetryAnomalies | null>(null);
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
    setResult(null);
    setBusy(false);
    setError('');
  };
  return (
    <section className="space-y-4 rounded border p-4">
      <h3 className="font-semibold">Unusual readings and drift</h3>
      <p className="text-sm text-muted-foreground">
        Screens stored readings with a robust statistical baseline and fits a
        straight-line trend. Use it to decide what to inspect; it is not a
        failure prediction.
      </p>
      <form
        className="grid gap-3 sm:grid-cols-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const current = ++revision.current;
          setBusy(true);
          setError('');
          setResult(null);
          const until = new Date();
          const params = new URLSearchParams({
            metric,
            since: new Date(
              until.getTime() - Number(days) * 86400000
            ).toISOString(),
            until: until.toISOString(),
            cutoff,
          });
          if (projectTo.trim()) params.set('projectTo', projectTo.trim());
          try {
            const data = await apiRequest<TelemetryAnomalies>(
              `/assets/${assetId}/telemetry/anomalies?${params}`
            );
            if (current === revision.current) setResult(data);
          } catch (cause) {
            if (current === revision.current)
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Analysis could not be loaded.'
              );
          } finally {
            if (current === revision.current) setBusy(false);
          }
        }}
      >
        <div>
          <Label htmlFor="anomaly-metric">Reading to analyze</Label>
          <Input
            id="anomaly-metric"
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
          <Label htmlFor="anomaly-range">Analysis window</Label>
          <select
            id="anomaly-range"
            className={selectClass}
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
        <div>
          <Label htmlFor="anomaly-cutoff">Sensitivity</Label>
          <select
            id="anomaly-cutoff"
            className={selectClass}
            value={cutoff}
            onChange={(event) => {
              change();
              setCutoff(event.target.value);
            }}
          >
            <option value="2.5">High (score above 2.5)</option>
            <option value="3.5">Standard (score above 3.5)</option>
            <option value="5">Low (score above 5)</option>
          </select>
        </div>
        <div>
          <Label htmlFor="anomaly-project">Project trend to level</Label>
          <Input
            id="anomaly-project"
            type="number"
            step="any"
            value={projectTo}
            placeholder="Optional"
            onChange={(event) => {
              change();
              setProjectTo(event.target.value);
            }}
          />
        </div>
        <Button disabled={busy || !metric.trim()}>Analyze readings</Button>
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {result && (
        <div className="space-y-3">
          <p role="status">
            {result.sampleCount} readings of {result.metric} analyzed
            {result.truncated ? ' (newest 5000 in the window)' : ''};{' '}
            {result.anomalyCount} unusual. Baseline:{' '}
            {result.baseline.median === null
              ? 'none'
              : `median ${format(result.baseline.median)}`}{' '}
            using {methods[result.baseline.method]}.
          </p>
          {result.trend && (
            <p className="text-sm">
              Trend: {result.trend.slopePerHour >= 0 ? '+' : ''}
              {format(result.trend.slopePerHour)} per hour (R²{' '}
              {format(result.trend.rSquared)}).
              {result.trend.projectedCrossingAt
                ? ` At this rate the fitted line reaches ${projectTo} around ${new Date(
                    result.trend.projectedCrossingAt
                  ).toLocaleString()}.`
                : projectTo.trim()
                  ? ` The fitted line is not heading to ${projectTo} within a year.`
                  : ''}
            </p>
          )}
          {result.anomalies.length ? (
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-left text-sm">
                <caption className="py-2 text-left">
                  Unusual readings (UTC)
                  {result.anomalies.length < result.anomalyCount
                    ? `, strongest ${result.anomalies.length}`
                    : ''}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Recorded</th>
                    <th scope="col">Value</th>
                    <th scope="col">Score</th>
                  </tr>
                </thead>
                <tbody>
                  {result.anomalies.map((item) => (
                    <tr key={item.at + item.value} className="border-t">
                      <th scope="row" className="py-2 font-normal">
                        {item.at}
                      </th>
                      <td>{format(item.value)}</td>
                      <td>
                        {format(item.score)} ({item.direction})
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No unusual readings at this sensitivity.</p>
          )}
        </div>
      )}
    </section>
  );
}
