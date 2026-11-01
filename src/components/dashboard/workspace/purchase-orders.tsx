'use client';
import { apiRequest } from '@/lib/api-client';
import type {
  DraftedPart,
  Part,
  PurchaseOrder,
  ReorderDraft,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { lineCount, PurchaseOrderPanel } from './purchase-order-panel';
import type { Perform } from './types';

const SKIPPED_SHOWN = 5;
/** Parts left out of a reorder draft because another draft already lists them. */
function skippedText(skipped: DraftedPart[]) {
  if (!skipped.length) return '';
  const shown = skipped
    .slice(0, SKIPPED_SHOWN)
    .map((part) => `${part.sku} (${part.purchaseOrderNumber})`)
    .join(', ');
  const more =
    skipped.length > SKIPPED_SHOWN
      ? ` and ${skipped.length - SKIPPED_SHOWN} more`
      : '';
  return ` Left out, already on a draft: ${shown}${more}.`;
}

/** Order what the reorder suggestions call for, then receive it into stock. */
export function PurchaseOrdersSection({
  orders,
  parts,
  busy,
  perform,
}: {
  orders: PurchaseOrder[];
  parts: Part[];
  busy: boolean;
  perform: Perform;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Purchase orders</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Draft one order for every part that needs reordering, place it with
          the supplier, then receive deliveries into stock at the ordered unit
          cost. Placed orders count with the stock on hand, so a part stops
          being suggested once they lift it above its reorder point, and parts
          already on a draft are left out of the next one.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const supplier = String(new FormData(form).get('supplier'));
            void perform(
              async () => {
                const order = await apiRequest<ReorderDraft>(
                  '/purchase-orders/from-reorder',
                  { method: 'POST', body: JSON.stringify({ supplier }) }
                );
                form.reset();
                return order;
              },
              (result) => {
                const order = result as ReorderDraft;
                return `Drafted ${order.number} with ${lineCount(order.lineCount)} from the reorder suggestions.${skippedText(order.skipped)}`;
              }
            );
          }}
        >
          <div className="sm:col-span-2">
            <Label htmlFor="reorder-supplier">
              Supplier for the reorder draft
            </Label>
            <Input
              id="reorder-supplier"
              name="supplier"
              required
              maxLength={120}
            />
          </div>
          <Button className="self-end" disabled={busy}>
            Draft order from reorder suggestions
          </Button>
        </form>
        {orders.length ? (
          <ul className="space-y-2">
            {orders.map((order) => (
              <li key={order.id}>
                <PurchaseOrderPanel
                  order={order}
                  parts={parts}
                  busy={busy}
                  perform={perform}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No purchase orders yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
