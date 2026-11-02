'use client';
import { apiRequest } from '@/lib/api-client';
import type { Asset } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { IsolationProcedurePanel } from './isolation';
import { ClassBadge, CriticalityPanel } from './criticality';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';

type Node = { asset: Asset; children: Node[] };

/**
 * Arrange the loaded assets as a forest. Assets whose parent is not among the loaded
 * records (the list holds the newest 100) are shown at the top level.
 */
export function assetForest(assets: Asset[]): Node[] {
  const nodes = new Map(
    assets.map((asset) => [asset.id, { asset, children: [] as Node[] }])
  );
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    const parent = node.asset.parentId && nodes.get(node.asset.parentId);
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: Node[]) => {
    list.sort((a, b) => a.asset.name.localeCompare(b.asset.name));
    list.forEach((node) => sort(node.children));
    return list;
  };
  return sort(roots);
}

/** IDs of an asset and everything below it among the loaded assets. */
function subtreeIds(node: Node, into = new Set<string>()) {
  into.add(node.asset.id);
  node.children.forEach((child) => subtreeIds(child, into));
  return into;
}

export function AssetsSection({
  assets,
  canManage = false,
  busy,
  perform,
}: {
  assets: Asset[];
  /** Assess criticality and edit isolation procedures (assets:write). */
  canManage?: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const forest = assetForest(assets);
  const sorted = [...assets].sort((a, b) => a.name.localeCompare(b.name));
  const renderNode = (node: Node) => {
    const { asset } = node;
    const blocked = subtreeIds(node);
    return (
      <li key={asset.id}>
        <div className="flex flex-wrap items-center gap-3 rounded border p-3">
          <span className="min-w-0 flex-1 break-words">
            {asset.name} ({asset.equipmentType}) -{' '}
            {asset.location || 'No location'}
            {node.children.length > 0 && ` - ${node.children.length} below`}
          </span>
          <ClassBadge riskClass={asset.criticality?.riskClass ?? null} />
          <Label className="sr-only" htmlFor={'parent-' + asset.id}>
            Parent for {asset.name}
          </Label>
          <select
            id={'parent-' + asset.id}
            className="max-w-48 rounded border bg-background p-2 text-sm"
            disabled={busy}
            value={asset.parentId ?? ''}
            onChange={(event) =>
              perform(
                () =>
                  apiRequest(`/assets/${asset.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      parentId: event.target.value || null,
                      version: asset.version,
                    }),
                  }),
                'Asset moved.'
              )
            }
          >
            <option value="">Top level</option>
            {asset.parentId && !assets.some((a) => a.id === asset.parentId) && (
              <option value={asset.parentId}>
                Current parent (not loaded)
              </option>
            )}
            {sorted
              .filter((option) => !blocked.has(option.id))
              .map((option) => (
                <option key={option.id} value={option.id}>
                  Under {option.name}
                </option>
              ))}
          </select>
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
            {['active', 'maintenance', 'offline', 'retired'].map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </div>
        <CriticalityPanel
          asset={asset}
          canManage={canManage}
          busy={busy}
          perform={perform}
        />
        <IsolationProcedurePanel
          asset={asset}
          canManage={canManage}
          busy={busy}
          perform={perform}
        />
        {node.children.length > 0 && (
          <ul
            aria-label={'Assets under ' + asset.name}
            className="mt-2 space-y-2 border-l pl-4"
          >
            {node.children.map(renderNode)}
          </ul>
        )}
      </li>
    );
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Asset registry</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-3 sm:grid-cols-4"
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
                  parentId: data.get('parentId') || null,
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
          <div>
            <Label htmlFor="asset-parent">Parent asset</Label>
            <select id="asset-parent" name="parentId" className={selectClass}>
              <option value="">None (top level)</option>
              {sorted.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <Button disabled={busy}>Register asset</Button>
        </form>
        <p className="text-xs text-muted-foreground">
          Nest assets up to six levels, for example site, area, line, cell,
          machine and component. Filter work orders by an asset and everything
          below it through the API.
        </p>
        {assets.length > 0 && (
          <ul aria-label="Asset tree" className="space-y-2">
            {forest.map(renderNode)}
          </ul>
        )}
        {!assets.length && <p>No assets registered yet.</p>}
      </CardContent>
    </Card>
  );
}
