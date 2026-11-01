'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { DowntimeReason } from '@/lib/oee';
import type { Asset, ProductionRun } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const percent = (value: number | null) =>
  value === null ? 'N/A' : value.toLocaleString() + '%';

/** Parse "Reason: minutes" lines; blank lines are ignored. */
export function parseDowntimeReasons(text: string): DowntimeReason[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^(.+?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(line);
      if (!match)
        throw new Error(
          `Write each downtime reason as "Reason: minutes" (check "${line.slice(0, 40)}").`
        );
      return { reason: match[1].trim(), minutes: Number(match[2]) };
    });
}

export function ProductionSection({
  assets,
  busy,
  perform,
}: {
  assets: Asset[];
  busy: boolean;
  perform: Perform;
}) {
  const [runs, setRuns] = useState<ProductionRun[]>([]);
  const load = useCallback(
    () =>
      apiRequest<{ items: ProductionRun[] }>('/production-runs?limit=10').then(
        (page) => setRuns(page.items)
      ),
    []
  );
  useEffect(() => {
    let active = true;
    apiRequest<{ items: ProductionRun[] }>('/production-runs?limit=10')
      .then((page) => {
        if (active) setRuns(page.items);
      })
      .catch(() => {
        // The workspace already reports backend and sign-in failures.
      });
    return () => {
      active = false;
    };
  }, []);
  const assetName = (id: string) =>
    assets.find((asset) => asset.id === id)?.name ?? 'Unlisted asset';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Production runs and measured OEE</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Record what a shift or batch actually produced. OEE is calculated from
          your recorded times and counts; it is not read from machines.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              const local = (name: string) =>
                new Date(String(data.get(name))).toISOString();
              await apiRequest('/production-runs', {
                method: 'POST',
                body: JSON.stringify({
                  assetId: data.get('assetId'),
                  startedAt: local('startedAt'),
                  endedAt: local('endedAt'),
                  plannedMinutes: Number(data.get('plannedMinutes')),
                  downtimeMinutes: Number(data.get('downtimeMinutes') || 0),
                  downtimeReasons: parseDowntimeReasons(
                    String(data.get('downtimeReasons') || '')
                  ),
                  idealCycleSeconds: Number(data.get('idealCycleSeconds')),
                  totalCount: Number(data.get('totalCount')),
                  goodCount: Number(data.get('goodCount')),
                }),
              });
              form.reset();
              await load();
            }, 'Production run recorded.');
          }}
        >
          <div>
            <Label htmlFor="run-asset">Producing asset</Label>
            <select
              id="run-asset"
              name="assetId"
              required
              className={selectClass}
            >
              <option value="">Choose an asset</option>
              {assets
                .filter((asset) => asset.status !== 'retired')
                .map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <Label htmlFor="run-start">Run start (your timezone)</Label>
            <Input
              id="run-start"
              name="startedAt"
              type="datetime-local"
              required
            />
          </div>
          <div>
            <Label htmlFor="run-end">Run end (your timezone)</Label>
            <Input id="run-end" name="endedAt" type="datetime-local" required />
          </div>
          <div>
            <Label htmlFor="run-planned">Planned production minutes</Label>
            <Input
              id="run-planned"
              name="plannedMinutes"
              type="number"
              min={0.1}
              step="any"
              required
            />
          </div>
          <div>
            <Label htmlFor="run-downtime">Downtime minutes</Label>
            <Input
              id="run-downtime"
              name="downtimeMinutes"
              type="number"
              min={0}
              step="any"
              defaultValue={0}
            />
          </div>
          <div>
            <Label htmlFor="run-cycle">Ideal cycle time (s/unit)</Label>
            <Input
              id="run-cycle"
              name="idealCycleSeconds"
              type="number"
              min={0.001}
              step="any"
              required
            />
          </div>
          <div>
            <Label htmlFor="run-total">Total units produced</Label>
            <Input
              id="run-total"
              name="totalCount"
              type="number"
              min={0}
              step={1}
              required
            />
          </div>
          <div>
            <Label htmlFor="run-good">Good units</Label>
            <Input
              id="run-good"
              name="goodCount"
              type="number"
              min={0}
              step={1}
              required
            />
          </div>
          <div>
            <Label htmlFor="run-reasons">
              Downtime reasons (one &quot;Reason: minutes&quot; per line)
            </Label>
            <Textarea
              id="run-reasons"
              name="downtimeReasons"
              maxLength={4000}
              placeholder={'Changeover: 20\nMaterial shortage: 15'}
            />
          </div>
          <Button className="self-end" disabled={busy || !assets.length}>
            Record production run
          </Button>
        </form>
        <ul className="space-y-2">
          {runs.map((run) => (
            <li
              key={run.id}
              className="flex flex-wrap items-center gap-3 rounded border p-3 text-sm"
            >
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{assetName(run.assetId)}</span>{' '}
                <time dateTime={run.startedAt}>
                  {new Date(run.startedAt).toLocaleString()}
                </time>
                : OEE {percent(run.oee.oeePercent)} (availability{' '}
                {percent(run.oee.availabilityPercent)}, performance{' '}
                {percent(run.oee.performancePercent)}, quality{' '}
                {percent(run.oee.qualityPercent)}); {run.goodCount} good of{' '}
                {run.totalCount}.
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    await apiRequest(`/production-runs/${run.id}`, {
                      method: 'DELETE',
                      body: JSON.stringify({ version: run.version }),
                    });
                    await load();
                  }, 'Production run deleted.')
                }
              >
                Delete run from{' '}
                {new Date(run.startedAt).toLocaleString(undefined, {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </Button>
            </li>
          ))}
        </ul>
        {!runs.length && <p>No production runs recorded yet.</p>}
      </CardContent>
    </Card>
  );
}
