'use client';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  Part,
  PurchaseOrder,
  PurchaseOrderDetail,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const amount = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const statusLabels: Record<PurchaseOrder['status'], string> = {
  draft: 'Draft',
  ordered: 'Ordered',
  partially_received: 'Partly received',
  received: 'Received',
  cancelled: 'Cancelled',
};
export const lineCount = (count: number) =>
  `${count} line${count === 1 ? '' : 's'}`;

type Act = (
  path: string,
  method: 'PATCH' | 'POST',
  body: () => unknown,
  success: (order: PurchaseOrderDetail) => string
) => Promise<void>;

function summary(order: PurchaseOrder) {
  return [
    `${order.number} from ${order.supplier}: ${statusLabels[order.status]}`,
    lineCount(order.lineCount),
    `total ${amount(order.totalCost)}`,
    ...(order.receivedCost ? [`received ${amount(order.receivedCost)}`] : []),
    ...(order.expectedAt && !order.closedAt
      ? [`expected ${order.expectedAt.slice(0, 10)}`]
      : []),
  ].join(', ');
}

/** One purchase order: its lines, loaded each time it is opened, and what can be done next. */
export function PurchaseOrderPanel({
  order,
  parts,
  busy,
  perform,
}: {
  order: PurchaseOrder;
  parts: Part[];
  busy: boolean;
  perform: Perform;
}) {
  const [detail, setDetail] = useState<PurchaseOrderDetail | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setDetail(
        await apiRequest<PurchaseOrderDetail>(`/purchase-orders/${order.id}`)
      );
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The purchase order could not be loaded.'
      );
    }
  }, [order.id]);
  const act: Act = (path, method, body, success) =>
    perform(
      async () => {
        const next = await apiRequest<PurchaseOrderDetail>(path, {
          method,
          body: JSON.stringify(body()),
        });
        setDetail(next);
        return next;
      },
      (result) => success(result as PurchaseOrderDetail)
    );
  const cancel = (current: PurchaseOrderDetail) => (
    <Button
      type="button"
      variant="outline"
      disabled={busy}
      onClick={() =>
        act(
          `/purchase-orders/${current.id}`,
          'PATCH',
          () => ({ status: 'cancelled', version: current.version }),
          (next) => `${next.number} cancelled.`
        )
      }
    >
      Cancel {current.number}
    </Button>
  );
  return (
    <details
      className="rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary className="cursor-pointer break-words">{summary(order)}</summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {detail?.status === 'draft' && (
          <DraftEditor
            key={detail.version}
            order={detail}
            parts={parts}
            busy={busy}
            act={act}
            cancel={cancel(detail)}
          />
        )}
        {(detail?.status === 'ordered' ||
          detail?.status === 'partially_received') && (
          <ReceiptForm
            key={detail.version}
            order={detail}
            busy={busy}
            act={act}
            cancel={cancel(detail)}
          />
        )}
        {(detail?.status === 'received' || detail?.status === 'cancelled') && (
          <ClosedOrder order={detail} />
        )}
      </div>
    </details>
  );
}

function DraftEditor({
  order,
  parts,
  busy,
  act,
  cancel,
}: {
  order: PurchaseOrderDetail;
  parts: Part[];
  busy: boolean;
  act: Act;
  cancel: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [adding, setAdding] = useState('');
  const prefix = 'po-' + order.id;
  const available = parts.filter(
    (part) =>
      part.active && !order.lines.some((line) => line.partId === part.id)
  );
  const changes = () => {
    const data = new FormData(form.current!);
    const kept = order.lines
      .filter((line) => data.get('remove-' + line.id) === null)
      .map((line) => ({
        partId: line.partId,
        quantity: Number(data.get('quantity-' + line.id)),
        unitCost: Number(data.get('cost-' + line.id)),
      }));
    const expected = String(data.get('expectedAt'));
    const email = String(data.get('supplierEmail')).trim();
    return {
      supplier: data.get('supplier'),
      supplierReference: data.get('supplierReference'),
      supplierEmail: email || null,
      expectedAt: expected ? expected + 'T00:00:00.000Z' : null,
      note: data.get('note'),
      lines: adding
        ? [
            ...kept,
            { partId: adding, quantity: Number(data.get('addQuantity')) },
          ]
        : kept,
      version: order.version,
    };
  };
  const path = `/purchase-orders/${order.id}`;
  return (
    <form
      ref={form}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void act(path, 'PATCH', changes, (next) => `${next.number} saved.`);
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <Label htmlFor={prefix + '-supplier'}>
            Supplier on {order.number}
          </Label>
          <Input
            id={prefix + '-supplier'}
            name="supplier"
            required
            maxLength={120}
            defaultValue={order.supplier}
          />
        </div>
        <div>
          <Label htmlFor={prefix + '-reference'}>
            Supplier reference on {order.number}
          </Label>
          <Input
            id={prefix + '-reference'}
            name="supplierReference"
            maxLength={64}
            defaultValue={order.supplierReference}
          />
        </div>
        <div>
          <Label htmlFor={prefix + '-email'}>
            Supplier email on {order.number}
          </Label>
          <Input
            id={prefix + '-email'}
            name="supplierEmail"
            type="email"
            maxLength={254}
            defaultValue={order.supplierEmail ?? ''}
          />
        </div>
        <div>
          <Label htmlFor={prefix + '-expected'}>
            Expected delivery for {order.number}
          </Label>
          <Input
            id={prefix + '-expected'}
            name="expectedAt"
            type="date"
            defaultValue={order.expectedAt?.slice(0, 10) ?? ''}
          />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={prefix + '-note'}>Note on {order.number}</Label>
          <Input
            id={prefix + '-note'}
            name="note"
            maxLength={1000}
            defaultValue={order.note}
          />
        </div>
      </div>
      <ul className="space-y-2">
        {order.lines.map((line) => {
          const id = prefix + '-' + line.id;
          return (
            <li
              key={line.id}
              className="grid gap-2 rounded border p-2 sm:grid-cols-4"
            >
              <p className="break-words sm:self-center">
                <span className="font-medium">{line.sku}</span> {line.name}
              </p>
              <div>
                <Label htmlFor={id + '-quantity'}>
                  Quantity of {line.sku} on {order.number}
                </Label>
                <Input
                  id={id + '-quantity'}
                  name={'quantity-' + line.id}
                  type="number"
                  min={0}
                  step="any"
                  required
                  defaultValue={line.quantity}
                />
              </div>
              <div>
                <Label htmlFor={id + '-cost'}>
                  Unit cost of {line.sku} on {order.number}
                </Label>
                <Input
                  id={id + '-cost'}
                  name={'cost-' + line.id}
                  type="number"
                  min={0}
                  step="any"
                  required
                  defaultValue={line.unitCost}
                />
              </div>
              <div className="flex items-center gap-2 sm:self-end">
                <input
                  id={id + '-remove'}
                  name={'remove-' + line.id}
                  type="checkbox"
                />
                <Label htmlFor={id + '-remove'}>
                  Remove {line.sku} from {order.number}
                </Label>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <Label htmlFor={prefix + '-add'}>Part to add to {order.number}</Label>
          <select
            id={prefix + '-add'}
            className={selectClass}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
          >
            <option value="">No part</option>
            {available.map((part) => (
              <option key={part.id} value={part.id}>
                {part.sku} - {part.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={prefix + '-add-quantity'}>
            Quantity to add to {order.number}
          </Label>
          <Input
            id={prefix + '-add-quantity'}
            name="addQuantity"
            type="number"
            min={0}
            step="any"
            required={adding !== ''}
            disabled={adding === ''}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy}>Save draft {order.number}</Button>
        <Button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!form.current!.reportValidity()) return;
            void act(
              path,
              'PATCH',
              () => ({ ...changes(), status: 'ordered' }),
              (next) => `${next.number} placed with ${next.supplier}.`
            );
          }}
        >
          Place order {order.number}
        </Button>
        {cancel}
      </div>
    </form>
  );
}

function ReceiptForm({
  order,
  busy,
  act,
  cancel,
}: {
  order: PurchaseOrderDetail;
  busy: boolean;
  act: Act;
  cancel: ReactNode;
}) {
  const prefix = 'po-' + order.id;
  const open = order.lines.filter((line) => line.outstandingQuantity > 0);
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void act(
          `/purchase-orders/${order.id}/receipts`,
          'POST',
          () => {
            const lines = open
              .map((line) => ({
                lineId: line.id,
                quantity: Number(data.get('receive-' + line.id) || 0),
              }))
              .filter((line) => line.quantity > 0);
            if (!lines.length)
              throw new Error(
                `Enter a quantity to receive on ${order.number}.`
              );
            return {
              lines,
              note: String(data.get('note') ?? ''),
              version: order.version,
            };
          },
          (next) =>
            next.status === 'received'
              ? `${next.number} received in full; stock updated.`
              : `Receipt posted to ${next.number}; stock updated.`
        );
      }}
    >
      <ul className="space-y-2">
        {order.lines.map((line) => (
          <li
            key={line.id}
            className="grid gap-2 rounded border p-2 sm:grid-cols-2"
          >
            <p className="break-words sm:self-center">
              <span className="font-medium">{line.sku}</span> {line.name}:
              ordered {amount(line.quantity)} {line.unit} at{' '}
              {amount(line.unitCost)}, received {amount(line.receivedQuantity)}
              {line.outstandingQuantity > 0
                ? `, ${amount(line.outstandingQuantity)} outstanding.`
                : '. Complete.'}
            </p>
            {line.outstandingQuantity > 0 && (
              <div>
                <Label htmlFor={prefix + '-' + line.id + '-receive'}>
                  Receive {line.sku} on {order.number}
                </Label>
                <Input
                  id={prefix + '-' + line.id + '-receive'}
                  name={'receive-' + line.id}
                  type="number"
                  min={0}
                  max={line.outstandingQuantity}
                  step="any"
                  defaultValue={line.outstandingQuantity}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div>
        <Label htmlFor={prefix + '-receipt-note'}>
          Receipt note for {order.number}
        </Label>
        <Input id={prefix + '-receipt-note'} name="note" maxLength={500} />
      </div>
      {order.status === 'partially_received' && (
        <p className="text-muted-foreground">
          Cancelling keeps what was received in stock and closes the rest.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy}>Post receipt for {order.number}</Button>
        {cancel}
      </div>
    </form>
  );
}

function ClosedOrder({ order }: { order: PurchaseOrderDetail }) {
  return (
    <>
      <ul className="space-y-1">
        {order.lines.map((line) => (
          <li key={line.id} className="break-words">
            <span className="font-medium">{line.sku}</span> {line.name}: ordered{' '}
            {amount(line.quantity)} {line.unit} at {amount(line.unitCost)},
            received {amount(line.receivedQuantity)}.
          </li>
        ))}
      </ul>
      <p>
        {statusLabels[order.status]} on{' '}
        <time dateTime={order.closedAt!}>{order.closedAt!.slice(0, 10)}</time>.
      </p>
    </>
  );
}
