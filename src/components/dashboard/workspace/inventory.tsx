'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Part } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const amount = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const optional = (value: FormDataEntryValue | null) =>
  value === null || String(value).trim() === '' ? undefined : Number(value);
function status(part: Part) {
  if (!part.active) return 'Inactive';
  const onOrder = part.onOrder ? `${amount(part.onOrder)} on order` : '';
  if (part.reorderNeeded)
    return [`Reorder ${amount(part.suggestedOrderQuantity)}`, onOrder]
      .filter(Boolean)
      .join(', ');
  return onOrder || 'In stock';
}

export function InventorySection({
  parts,
  busy,
  perform,
}: {
  parts: Part[];
  busy: boolean;
  perform: Perform;
}) {
  const [kind, setKind] = useState<'receive' | 'adjust'>('receive');
  const low = parts.filter((part) => part.reorderNeeded);
  const covered = parts.filter(
    (part) => part.belowReorderPoint && !part.reorderNeeded
  );
  const value = parts.reduce((sum, part) => sum + part.stockValue, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Spare parts inventory</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Stock changes only through recorded movements. Receipts update a
          moving average cost; issues to work orders are valued at that average.
        </p>
        <p role="note" className="text-sm">
          {parts.length} part{parts.length === 1 ? '' : 's'} listed, stock value{' '}
          {amount(value)}.{' '}
          {low.length
            ? `${low.length} at or below the reorder point: ${low
                .map((part) => part.sku)
                .join(', ')}.`
            : 'Nothing needs reordering.'}
          {covered.length
            ? ` ${covered.length} covered by open purchase orders: ${covered
                .map((part) => part.sku)
                .join(', ')}.`
            : ''}
        </p>
        <form
          className="grid gap-3 sm:grid-cols-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              await apiRequest('/parts', {
                method: 'POST',
                body: JSON.stringify({
                  sku: data.get('sku'),
                  name: data.get('name'),
                  unit: data.get('unit') || undefined,
                  unitCost: optional(data.get('unitCost')),
                  initialQuantity: optional(data.get('initialQuantity')),
                  reorderPoint: optional(data.get('reorderPoint')),
                  reorderQuantity: optional(data.get('reorderQuantity')),
                  location: data.get('location') || undefined,
                }),
              });
              form.reset();
            }, 'Part added.');
          }}
        >
          <div>
            <Label htmlFor="part-sku">SKU</Label>
            <Input id="part-sku" name="sku" required maxLength={64} />
          </div>
          <div>
            <Label htmlFor="part-name">Part name</Label>
            <Input id="part-name" name="name" required maxLength={120} />
          </div>
          <div>
            <Label htmlFor="part-unit">Unit of measure</Label>
            <Input
              id="part-unit"
              name="unit"
              maxLength={16}
              placeholder="each"
            />
          </div>
          <div>
            <Label htmlFor="part-location">Storage location</Label>
            <Input id="part-location" name="location" maxLength={120} />
          </div>
          <div>
            <Label htmlFor="part-cost">Unit cost</Label>
            <Input
              id="part-cost"
              name="unitCost"
              type="number"
              min={0}
              step="any"
            />
          </div>
          <div>
            <Label htmlFor="part-opening">Opening quantity</Label>
            <Input
              id="part-opening"
              name="initialQuantity"
              type="number"
              min={0}
              step="any"
            />
          </div>
          <div>
            <Label htmlFor="part-reorder">Reorder point</Label>
            <Input
              id="part-reorder"
              name="reorderPoint"
              type="number"
              min={0}
              step="any"
            />
          </div>
          <div>
            <Label htmlFor="part-reorder-quantity">Reorder quantity</Label>
            <Input
              id="part-reorder-quantity"
              name="reorderQuantity"
              type="number"
              min={0}
              step="any"
            />
          </div>
          <Button disabled={busy}>Add part</Button>
        </form>
        <form
          className="grid gap-3 sm:grid-cols-5"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              await apiRequest(`/parts/${data.get('partId')}/transactions`, {
                method: 'POST',
                body: JSON.stringify({
                  kind,
                  quantity: Number(data.get('quantity')),
                  ...(kind === 'receive'
                    ? { unitCost: optional(data.get('movementCost')) }
                    : {}),
                  note: String(data.get('note') || ''),
                }),
              });
              form.reset();
            }, 'Stock movement recorded.');
          }}
        >
          <div>
            <Label htmlFor="movement-part">Stock part</Label>
            <select
              id="movement-part"
              name="partId"
              required
              className={selectClass}
            >
              <option value="">Choose a part</option>
              {parts.map((part) => (
                <option key={part.id} value={part.id}>
                  {part.sku} - {part.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="movement-kind">Movement</Label>
            <select
              id="movement-kind"
              className={selectClass}
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as 'receive' | 'adjust')
              }
            >
              <option value="receive">Receive stock</option>
              <option value="adjust">Count adjustment (+/-)</option>
            </select>
          </div>
          <div>
            <Label htmlFor="movement-quantity">Movement quantity</Label>
            <Input
              id="movement-quantity"
              name="quantity"
              type="number"
              step="any"
              required
            />
          </div>
          {kind === 'receive' ? (
            <div>
              <Label htmlFor="movement-cost">Received unit cost</Label>
              <Input
                id="movement-cost"
                name="movementCost"
                type="number"
                min={0}
                step="any"
                placeholder="Current average"
              />
            </div>
          ) : null}
          <div>
            <Label htmlFor="movement-note">
              {kind === 'adjust' ? 'Reason (required)' : 'Reference'}
            </Label>
            <Input
              id="movement-note"
              name="note"
              maxLength={500}
              required={kind === 'adjust'}
            />
          </div>
          <Button disabled={busy || !parts.length}>Record movement</Button>
        </form>
        {parts.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="py-2 text-left">
                Parts by name (newest 100 shown)
              </caption>
              <thead>
                <tr>
                  <th scope="col">Part</th>
                  <th scope="col">On hand</th>
                  <th scope="col">Unit cost</th>
                  <th scope="col">Value</th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {parts.map((part) => (
                  <tr key={part.id} className="border-t">
                    <th scope="row" className="py-2 font-normal">
                      <span className="font-medium">{part.sku}</span>{' '}
                      {part.name}
                      {part.location ? ` (${part.location})` : ''}
                    </th>
                    <td>
                      {amount(part.onHand)} {part.unit}
                    </td>
                    <td>{amount(part.unitCost)}</td>
                    <td>{amount(part.stockValue)}</td>
                    <td>{status(part)}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          perform(
                            () =>
                              apiRequest(`/parts/${part.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({
                                  active: !part.active,
                                  version: part.version,
                                }),
                              }),
                            part.active
                              ? 'Part deactivated.'
                              : 'Part reactivated.'
                          )
                        }
                      >
                        {part.active ? 'Deactivate' : 'Reactivate'} {part.sku}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No spare parts yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
