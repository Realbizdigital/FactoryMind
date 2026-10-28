'use client';
import { useState } from 'react';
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
export function AssetsSection({
  assets,
  busy,
  perform,
}: {
  assets: Asset[];
  busy: boolean;
  perform: Perform;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Asset registry</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              await apiRequest('/assets', {
                method: 'POST',
                body: JSON.stringify({
                  name: data.get('name'),
                  equipmentType: data.get('equipmentType'),
                  location: data.get('location'),
                }),
              });
              form.reset();
            }, 'Asset registered.');
          }}
        >
          <div>
            <Label htmlFor="asset-name">Asset name</Label>
            <Input id="asset-name" name="name" required maxLength={120} />
          </div>
          <div>
            <Label htmlFor="asset-type">Equipment type</Label>
            <Input
              id="asset-type"
              name="equipmentType"
              required
              maxLength={100}
            />
          </div>
          <div>
            <Label htmlFor="asset-location">Location</Label>
            <Input id="asset-location" name="location" maxLength={150} />
          </div>
          <Button disabled={busy}>Register asset</Button>
        </form>
        <ul className="space-y-2">
          {assets.map((asset) => (
            <li
              className="flex flex-wrap items-center gap-3 rounded border p-3"
              key={asset.id}
            >
              <span className="min-w-0 flex-1 break-words">
                {asset.name} ({asset.equipmentType}) -{' '}
                {asset.location || 'No location'}
              </span>
              <Label className="sr-only" htmlFor={'status-' + asset.id}>
                Status for {asset.name}
              </Label>
              <select
                id={'status-' + asset.id}
                className="rounded border bg-background p-2 text-sm"
                disabled={busy}
                value={asset.status}
                onChange={(event) =>
                  perform(
                    () =>
                      apiRequest(`/assets/${asset.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          status: event.target.value,
                          version: asset.version,
                        }),
                      }),
                    'Asset status updated.'
                  )
                }
              >
                {['active', 'maintenance', 'offline', 'retired'].map(
                  (status) => (
                    <option key={status}>{status}</option>
                  )
                )}
              </select>
            </li>
          ))}
        </ul>
        {!assets.length && <p>No assets registered yet.</p>}
      </CardContent>
    </Card>
  );
}
