'use client';
import { apiRequest } from '@/lib/api-client';
import type {
  Part,
  PurchaseOrder,
  PurchaseOrderDetail,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { lineCount, PurchaseOrderPanel } from './purchase-order-panel';
import type { Perform } from './types';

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
          Draft one order for every active part at or below its reorder point,
          place it with the supplier, then receive deliveries into stock at the
          ordered unit cost. Quantities on placed orders count as on order, so
          those parts stop being suggested for reordering.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const supplier = String(new FormData(form).get('supplier'));
            void perform(
              async () => {
                const order = await apiRequest<PurchaseOrderDetail>(
                  '/purchase-orders/from-reorder',
                  { method: 'POST', body: JSON.stringify({ supplier }) }
                );
                form.reset();
                return order;
              },
              (result) => {
                const order = result as PurchaseOrderDetail;
                return `Drafted ${order.number} with ${lineCount(order.lineCount)} from the reorder suggestions.`;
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
