'use client';
import { useCallback, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Checklist, WorkOrder } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';

/** A work order's checklist, loaded when first opened. */
export function OrderChecklistPanel({
  order,
  busy,
  perform,
}: {
  order: WorkOrder;
  busy: boolean;
  perform: Perform;
}) {
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [error, setError] = useState('');
  const path = `/work-orders/${order.id}/checklist`;
  const load = useCallback(async () => {
    try {
      setChecklist(await apiRequest<Checklist>(path));
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Checklist could not be loaded.'
      );
    }
  }, [path]);
  const act = (
    target: string,
    init: RequestInit,
    success: string,
    after?: () => void
  ) =>
    perform(async () => {
      setChecklist(await apiRequest<Checklist>(target, init));
      after?.();
    }, success);
  const editable = order.status === 'open' || order.status === 'in_progress';
  const prefix = 'checklist-' + order.id;
  const progress = checklist ?? order.checklist;
  return (
    <details
      className="rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !checklist) void load();
      }}
    >
      <summary className="cursor-pointer">
        Checklist for {order.title} ({progress.done} of {progress.total} done
        {progress.requiredOpen
          ? `, ${progress.requiredOpen} required open`
          : ''}
        )
      </summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {checklist && (
          <>
            <ul className="space-y-1">
              {checklist.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.done}
                      disabled={busy || !editable}
                      onChange={(event) =>
                        act(
                          `${path}/${item.id}`,
                          {
                            method: 'PATCH',
                            body: JSON.stringify({
                              done: event.target.checked,
                            }),
                          },
                          event.target.checked
                            ? 'Checklist item done.'
                            : 'Checklist item reopened.'
                        )
                      }
                    />
                    <span className="break-words">
                      {item.description}
                      {item.required ? '' : ' (optional)'}
                    </span>
                  </label>
                  {editable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        act(
                          `${path}/${item.id}`,
                          { method: 'DELETE' },
                          'Checklist item removed.'
                        )
                      }
                    >
                      Remove step {item.position}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {!checklist.items.length && <p>No checklist steps.</p>}
            {editable ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  void act(
                    path,
                    {
                      method: 'POST',
                      body: JSON.stringify({
                        description: data.get('description'),
                        required: data.get('required') === 'on',
                      }),
                    },
                    'Checklist step added.',
                    () => form.reset()
                  );
                }}
              >
                <div className="min-w-0 flex-1">
                  <Label htmlFor={prefix + '-step'}>New checklist step</Label>
                  <Input
                    id={prefix + '-step'}
                    name="description"
                    required
                    maxLength={200}
                  />
                </div>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="required" defaultChecked />
                  Required to complete
                </label>
                <Button disabled={busy}>Add step</Button>
              </form>
            ) : (
              <p>Reopen this work order to change its checklist.</p>
            )}
          </>
        )}
      </div>
    </details>
  );
}
