'use client';
import { TelemetryAnalytics } from './telemetry-analytics';
import { TelemetryAnomalyPanel } from './telemetry-anomalies';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, WorkOrder } from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
export function TelemetrySection({
  assets,
  busy,
  perform,
  fail,
}: {
  assets: Asset[];
  busy: boolean;
  perform: Perform;
  fail: (cause: unknown) => void;
}) {
  type Page<T> = { items: T[]; total: number };
  const [selectedAsset, setSelectedAsset] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const [telemetry, setTelemetry] = useState<
    { id: string; recordedAt: string; readings: Record<string, number> }[]
  >([]);
  const loadTelemetry = async () => {
    const current = ++revision.current;
    try {
      const result = await apiRequest<
        Page<{
          id: string;
          recordedAt: string;
          readings: Record<string, number>;
        }>
      >(`/assets/${selectedAsset}/telemetry?limit=10`);
      if (current === revision.current) setTelemetry(result.items);
    } catch (cause) {
      if (current === revision.current) fail(cause);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Telemetry ingestion and recent samples</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Submit explicitly entered numeric readings to an owned asset. This is
          an HTTP ingestion tool, not a live sensor connector.
        </p>
        <Label htmlFor="telemetry-asset">Telemetry asset</Label>
        <select
          id="telemetry-asset"
          className={selectClass}
          value={selectedAsset}
          onChange={(event) => {
            revision.current++;
            setSelectedAsset(event.target.value);
            setTelemetry([]);
          }}
        >
          <option value="">Choose an asset</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.name}
            </option>
          ))}
        </select>
        {selectedAsset && (
          <>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void perform(async () => {
                  const readings = JSON.parse(String(data.get('readings')));
                  await apiRequest(`/assets/${selectedAsset}/telemetry`, {
                    method: 'POST',
                    body: JSON.stringify({
                      batchId: crypto.randomUUID(),
                      samples: [
                        {
                          recordedAt: new Date().toISOString(),
                          readings,
                        },
                      ],
                    }),
                  });
                  await loadTelemetry();
                }, 'Telemetry sample stored.');
              }}
            >
              <Label htmlFor="sample-readings">
                Numeric readings (JSON object)
              </Label>
              <Textarea
                id="sample-readings"
                name="readings"
                required
                maxLength={10000}
                defaultValue={'{"temperature_celsius":75,"vibration_hz":0.02}'}
              />
              <Button disabled={busy}>Store sample</Button>
            </form>
            <Button variant="outline" disabled={busy} onClick={loadTelemetry}>
              Load 10 recent samples
            </Button>
            <TelemetryAnalytics key={selectedAsset} assetId={selectedAsset} />
            <TelemetryAnomalyPanel
              key={'anomalies-' + selectedAsset}
              assetId={selectedAsset}
            />
            <ul className="space-y-2">
              {telemetry.map((sample) => (
                <li
                  key={sample.id}
                  className="break-all rounded border p-2 font-mono text-xs"
                >
                  {sample.recordedAt}: {JSON.stringify(sample.readings)}
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
