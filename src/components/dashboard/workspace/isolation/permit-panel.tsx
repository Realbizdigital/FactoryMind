'use client';
import { useCallback, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  IsolationStepName,
  Permit,
  PermitIsolation,
  WorkOrder,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from '../types';
import {
  energyLabels,
  isolatedPoints,
  nextSteps,
  permitSummary,
  PrintLink,
  when,
} from './shared';

const stepLabels: Record<IsolationStepName, string> = {
  applied: 'Applied',
  verified: 'Verified',
  removed: 'Removed',
};

function StepRecord({ point }: { point: PermitIsolation }) {
  const steps = (['applied', 'verified', 'removed'] as const).filter(
    (name) => point[name]
  );
  if (!steps.length) return <p>Not applied.</p>;
  return (
    <ul>
      {steps.map((name) => {
        const step = point[name]!;
        return (
          <li key={name}>
            {stepLabels[name]} by {step.by} at{' '}
            <time dateTime={step.at}>{when(step.at)}</time> (recorded by{' '}
            {step.recordedBy})
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The permit to work of one order: planners issue and close it, technicians record each
 * isolation point applied, verified and removed. Permits load when the panel is opened.
 */
export function PermitPanel({
  order,
  canIssue,
  canRecord,
  busy,
  perform,
}: {
  order: WorkOrder;
  canIssue: boolean;
  canRecord: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const [permits, setPermits] = useState<Permit[] | null>(null);
  const [by, setBy] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setPermits(
        (
          await apiRequest<{ items: Permit[] }>(
            `/permits?workOrderId=${order.id}&limit=20`
          )
        ).items
      );
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Permits could not be loaded.'
      );
    }
  }, [order.id]);
  const keep = (permit: Permit) =>
    setPermits((list) => [
      permit,
      ...(list ?? []).filter((other) => other.id !== permit.id),
    ]);
  // People record on the same permit at once, at different points. A refused action
  // reloads the permits, so the next one carries the version now stored.
  const act = (run: () => Promise<Permit>, success: Parameters<Perform>[1]) =>
    perform(async () => {
      try {
        const permit = await run();
        keep(permit);
        return permit;
      } catch (cause) {
        await load();
        throw cause;
      }
    }, success);
  const current = permits?.find((permit) => permit.status === 'issued');
  const earlier = permits?.filter((permit) => permit !== current) ?? [];
  const workable = order.status === 'open' || order.status === 'in_progress';
  const prefix = 'permit-' + order.id;
  return (
    <details
      className="rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !permits) void load();
      }}
    >
      <summary className="cursor-pointer">
        Permit to work for {order.title}: {permitSummary(order)}
      </summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {permits && current && (
          <div className="space-y-2">
            <p>
              {current.number} issued by {current.issuedByName} at{' '}
              <time dateTime={current.issuedAt}>{when(current.issuedAt)}</time>.{' '}
              {isolatedPoints(current)} of {current.isolations.length} points
              isolated. <PrintLink permit={current} />
            </p>
            {current.note && (
              <p className="break-words text-muted-foreground">
                {current.note}
              </p>
            )}
            {canRecord && (
              <div className="max-w-sm">
                <Label htmlFor={prefix + '-by'}>
                  Name on the lock for {order.title}
                </Label>
                <Input
                  id={prefix + '-by'}
                  value={by}
                  maxLength={80}
                  onChange={(event) => setBy(event.target.value)}
                />
              </div>
            )}
            <ol className="space-y-2">
              {current.isolations.map((point) => (
                <li key={point.position} className="rounded border p-2">
                  <p className="font-medium">
                    {point.position}. {energyLabels[point.energyType]} -{' '}
                    {point.location}
                  </p>
                  <p className="break-words">Isolate: {point.method}</p>
                  <p className="break-words">Verify: {point.verification}</p>
                  <StepRecord point={point} />
                  {canRecord && (
                    <div className="mt-1 flex flex-wrap gap-2">
                      {nextSteps(current, point).map((step) => (
                        <Button
                          key={step}
                          size="sm"
                          variant="outline"
                          disabled={busy || !by.trim()}
                          onClick={() =>
                            act(
                              () =>
                                apiRequest<Permit>(
                                  `/permits/${current.id}/steps`,
                                  {
                                    method: 'POST',
                                    body: JSON.stringify({
                                      position: point.position,
                                      step,
                                      by: by.trim(),
                                      version: current.version,
                                    }),
                                  }
                                ),
                              `Point ${point.position} ${step} on ${current.number}.`
                            )
                          }
                        >
                          Confirm point {point.position} {step}
                        </Button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {canRecord && !by.trim() && (
              <p className="text-xs text-muted-foreground">
                Enter the name on the lock and tag to record a step.
              </p>
            )}
            {canIssue && current.restored && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  act(
                    () =>
                      apiRequest<Permit>(`/permits/${current.id}/close`, {
                        method: 'POST',
                        body: JSON.stringify({ version: current.version }),
                      }),
                    `${current.number} closed.`
                  )
                }
              >
                Close {current.number}
              </Button>
            )}
          </div>
        )}
        {permits && !current && order.isolation.required && workable && (
          <>
            {canIssue ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const note = String(new FormData(form).get('note') ?? '');
                  void act(
                    async () => {
                      const issued = await apiRequest<Permit>('/permits', {
                        method: 'POST',
                        body: JSON.stringify({ workOrderId: order.id, note }),
                      });
                      form.reset();
                      return issued;
                    },
                    (issued) =>
                      `${(issued as Permit).number} issued for ${order.title}.`
                  );
                }}
              >
                <div className="min-w-0 flex-1">
                  <Label htmlFor={prefix + '-note'}>
                    Permit note for {order.title}
                  </Label>
                  <Input id={prefix + '-note'} name="note" maxLength={1000} />
                </div>
                <Button disabled={busy}>Issue permit</Button>
              </form>
            ) : (
              <p>A planner issues the permit before this work starts.</p>
            )}
          </>
        )}
        {earlier.length > 0 && (
          <ul aria-label={`Earlier permits for ${order.title}`}>
            {earlier.map((permit) => (
              <li key={permit.id}>
                {permit.number} {permit.status} by {permit.closedByName} at{' '}
                <time dateTime={permit.closedAt!}>
                  {when(permit.closedAt!)}
                </time>
                . <PrintLink permit={permit} />
              </li>
            ))}
          </ul>
        )}
        {permits && !permits.length && !order.isolation.required && (
          <p>No permits for this work.</p>
        )}
      </div>
    </details>
  );
}
