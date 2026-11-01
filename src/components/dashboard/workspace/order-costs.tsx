'use client';
import { useCallback, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { OrderCosts, Part, WorkOrder } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const amount = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Parts, labor and cost for one work order, loaded when first opened. */
export function OrderCostsPanel({
  order,
  parts,
  busy,
  perform,
}: {
  order: WorkOrder;
  parts: Part[];
  busy: boolean;
  perform: Perform;
}) {
  const [costs, setCosts] = useState<OrderCosts | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setCosts(await apiRequest<OrderCosts>(`/work-orders/${order.id}/costs`));
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Costs could not be loaded.'
      );
    }
  }, [order.id]);
  const prefix = 'order-' + order.id;
  const cancelled = order.status === 'cancelled';
  const act = (
    path: string,
    init: RequestInit,
    success: string,
    after?: () => void
  ) =>
    perform(async () => {
      setCosts(await apiRequest<OrderCosts>(path, init));
      after?.();
    }, success);
  return (
    <details
      className="rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !costs) void load();
      }}
    >
      <summary className="cursor-pointer">
        Parts, labor and cost for {order.title}
      </summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {costs && (
          <>
            <p>
              Total {amount(costs.totals.totalCost)}: parts{' '}
              {amount(costs.totals.partsCost)}, labor{' '}
              {amount(costs.totals.laborCost)} for{' '}
              {amount(costs.totals.laborHours)} h.
            </p>
            <ul className="space-y-1">
              {costs.parts.map((line) => (
                <li key={line.partId}>
                  {line.sku} {line.name}: {amount(line.quantity)} {line.unit},{' '}
                  {amount(line.cost)}
                </li>
              ))}
              {costs.labor.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span>
                    {entry.technician}, {amount(entry.hours)} h on{' '}
                    <time dateTime={entry.performedAt}>
                      {new Date(entry.performedAt).toLocaleDateString()}
                    </time>
                    : {amount(entry.cost)}
                    {entry.note ? ` (${entry.note})` : ''}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      act(
                        `/work-orders/${order.id}/labor/${entry.id}`,
                        { method: 'DELETE' },
                        'Labor entry removed.'
                      )
                    }
                  >
                    Remove labor by {entry.technician}
                  </Button>
                </li>
              ))}
            </ul>
            {cancelled ? (
              <p>Reopen this work order to book parts or labor.</p>
            ) : (
              <>
                <form
                  className="grid gap-2 sm:grid-cols-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const data = new FormData(form);
                    void act(
                      `/work-orders/${order.id}/parts`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          partId: data.get('partId'),
                          quantity: Number(data.get('quantity')),
                          kind: data.get('kind'),
                        }),
                      },
                      data.get('kind') === 'return'
                        ? 'Parts returned to stock.'
                        : 'Parts issued.',
                      () => form.reset()
                    );
                  }}
                >
                  <div>
                    <Label htmlFor={prefix + '-part'}>Part to book</Label>
                    <select
                      id={prefix + '-part'}
                      name="partId"
                      required
                      className={selectClass}
                    >
                      <option value="">Choose a part</option>
                      {parts
                        .filter((part) => part.active)
                        .map((part) => (
                          <option key={part.id} value={part.id}>
                            {part.sku} ({amount(part.onHand)} {part.unit})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor={prefix + '-kind'}>Booking</Label>
                    <select
                      id={prefix + '-kind'}
                      name="kind"
                      className={selectClass}
                      defaultValue="issue"
                    >
                      <option value="issue">Issue from stock</option>
                      <option value="return">Return to stock</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor={prefix + '-quantity'}>Part quantity</Label>
                    <Input
                      id={prefix + '-quantity'}
                      name="quantity"
                      type="number"
                      min={0}
                      step="any"
                      required
                    />
                  </div>
                  <Button className="self-end" disabled={busy}>
                    Book parts
                  </Button>
                </form>
                <form
                  className="grid gap-2 sm:grid-cols-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const data = new FormData(form);
                    void act(
                      `/work-orders/${order.id}/labor`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          technician: data.get('technician'),
                          hours: Number(data.get('hours')),
                          hourlyRate: Number(data.get('hourlyRate') || 0),
                        }),
                      },
                      'Labor logged.',
                      () => form.reset()
                    );
                  }}
                >
                  <div>
                    <Label htmlFor={prefix + '-technician'}>Technician</Label>
                    <Input
                      id={prefix + '-technician'}
                      name="technician"
                      required
                      maxLength={80}
                    />
                  </div>
                  <div>
                    <Label htmlFor={prefix + '-hours'}>Hours worked</Label>
                    <Input
                      id={prefix + '-hours'}
                      name="hours"
                      type="number"
                      min={0.01}
                      max={24}
                      step="any"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor={prefix + '-rate'}>Hourly rate</Label>
                    <Input
                      id={prefix + '-rate'}
                      name="hourlyRate"
                      type="number"
                      min={0}
                      step="any"
                    />
                  </div>
                  <Button className="self-end" disabled={busy}>
                    Log labor
                  </Button>
                </form>
              </>
            )}
          </>
        )}
      </div>
    </details>
  );
}
