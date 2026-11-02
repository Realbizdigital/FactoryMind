'use client';
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  EnergyType,
  IsolationPoint,
  IsolationProcedure,
  IsolationStepName,
  Permit,
  PermitIsolation,
  WorkOrder,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const when = (time: string) => new Date(time).toLocaleString();

export const energyLabels: Record<EnergyType, string> = {
  electrical: 'Electrical',
  pneumatic: 'Pneumatic',
  hydraulic: 'Hydraulic',
  thermal: 'Thermal',
  chemical: 'Chemical',
  mechanical: 'Mechanical',
  gravity: 'Gravity',
};
const stepLabels: Record<IsolationStepName, string> = {
  applied: 'Applied',
  verified: 'Verified',
  removed: 'Removed',
};
const POINT_LIMIT = 30;

/** Points isolated right now: applied and verified, and not yet removed. */
export const isolatedPoints = (permit: Permit) =>
  permit.isolations.filter((point) => point.verified && !point.removed).length;

/** One asset's energy isolation procedure, loaded when first opened; planners edit it. */
export function IsolationProcedurePanel({
  asset,
  canManage,
  busy,
  perform,
}: {
  asset: Asset;
  canManage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const [procedure, setProcedure] = useState<IsolationProcedure | null>(null);
  const [error, setError] = useState('');
  const path = `/assets/${asset.id}/isolation-procedure`;
  const load = useCallback(async () => {
    try {
      setProcedure(await apiRequest<IsolationProcedure>(path));
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The isolation procedure could not be loaded.'
      );
    }
  }, [path]);
  // A refused save (another planner saved first, or a permit is in force) reloads the
  // procedure, so the next save starts from what is stored.
  const save = (
    current: IsolationProcedure,
    points: IsolationPoint[],
    success: string,
    after?: () => void
  ) =>
    perform(async () => {
      try {
        setProcedure(
          await apiRequest<IsolationProcedure>(path, {
            method: 'PATCH',
            body: JSON.stringify({
              points: points.map(
                ({ energyType, location, method, verification }) => ({
                  energyType,
                  location,
                  method,
                  verification,
                })
              ),
              version: current.version,
            }),
          })
        );
      } catch (cause) {
        await load();
        throw cause;
      }
      after?.();
    }, success);
  const prefix = 'isolation-' + asset.id;
  return (
    <details
      className="mt-2 rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !procedure) void load();
      }}
    >
      <summary className="cursor-pointer">
        Isolation procedure for {asset.name}
        {procedure &&
          ` (${procedure.points.length} point${procedure.points.length === 1 ? '' : 's'})`}
      </summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {procedure && (
          <>
            {procedure.points.length ? (
              <ol className="space-y-2">
                {procedure.points.map((point, index) => (
                  <li key={point.position} className="rounded border p-2">
                    <p className="font-medium">
                      {point.position}. {energyLabels[point.energyType]} -{' '}
                      {point.location}
                    </p>
                    <p className="break-words">Isolate: {point.method}</p>
                    <p className="break-words">Verify: {point.verification}</p>
                    {canManage && (
                      <div className="mt-1 flex flex-wrap gap-2">
                        {index > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              const points = [...procedure.points];
                              [points[index - 1], points[index]] = [
                                points[index],
                                points[index - 1],
                              ];
                              void save(
                                procedure,
                                points,
                                `Point ${point.position} moved up.`
                              );
                            }}
                          >
                            Move point {point.position} up
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            save(
                              procedure,
                              procedure.points.filter(
                                (other) => other !== point
                              ),
                              `Point ${point.position} removed.`
                            )
                          }
                        >
                          Remove point {point.position}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p>
                No isolation procedure: work on {asset.name} starts without a
                permit.
              </p>
            )}
            {canManage && procedure.points.length < POINT_LIMIT && (
              <form
                className="grid gap-2 sm:grid-cols-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  void save(
                    procedure,
                    [
                      ...procedure.points,
                      {
                        position: procedure.points.length + 1,
                        energyType: String(
                          data.get('energyType')
                        ) as EnergyType,
                        location: String(data.get('location')),
                        method: String(data.get('method')),
                        verification: String(data.get('verification')),
                      },
                    ],
                    'Isolation point added.',
                    () => form.reset()
                  );
                }}
              >
                <div>
                  <Label htmlFor={prefix + '-energy'}>
                    Energy type for {asset.name}
                  </Label>
                  <select
                    id={prefix + '-energy'}
                    name="energyType"
                    className={selectClass}
                    defaultValue="electrical"
                  >
                    {Object.entries(energyLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor={prefix + '-location'}>
                    Where to isolate on {asset.name}
                  </Label>
                  <Input
                    id={prefix + '-location'}
                    name="location"
                    required
                    maxLength={150}
                  />
                </div>
                <div>
                  <Label htmlFor={prefix + '-method'}>
                    How to isolate on {asset.name}
                  </Label>
                  <Input
                    id={prefix + '-method'}
                    name="method"
                    required
                    maxLength={300}
                  />
                </div>
                <div>
                  <Label htmlFor={prefix + '-verification'}>
                    How to verify on {asset.name}
                  </Label>
                  <Input
                    id={prefix + '-verification'}
                    name="verification"
                    required
                    maxLength={300}
                  />
                </div>
                <Button disabled={busy}>Add isolation point</Button>
              </form>
            )}
            <p className="text-xs text-muted-foreground">
              Points are applied in this order and removed in reverse. The
              procedure cannot change while a permit on {asset.name} is in
              force.
            </p>
          </>
        )}
      </div>
    </details>
  );
}

/** The steps that can be recorded on a point now, following the procedure's order. */
export function nextSteps(
  permit: Permit,
  point: PermitIsolation
): IsolationStepName[] {
  if (!point.applied)
    return permit.isolations.every(
      (other) => other.position >= point.position || other.applied
    )
      ? ['applied']
      : [];
  if (point.removed) return [];
  const removable = permit.isolations.every(
    (other) =>
      other.position <= point.position || !other.applied || other.removed
  );
  return [
    ...(point.verified ? [] : (['verified'] as const)),
    ...(removable ? (['removed'] as const) : []),
  ];
}

/** Where a work order stands with its permit, in words. */
export function permitSummary(order: Pick<WorkOrder, 'status' | 'isolation'>) {
  const { required, permit } = order.isolation;
  if (permit?.status === 'issued')
    return `${permit.number} in force, ${
      permit.isolated
        ? 'isolated'
        : permit.restored
          ? 'not isolated'
          : 'partly isolated'
    }`;
  const ended =
    permit &&
    (permit.status === 'cancelled' && !permit.restored
      ? `${permit.number} cancelled with isolations not recorded as removed`
      : `${permit.number} ${permit.status}`);
  if (required && order.status === 'open')
    return ended
      ? `needed before work starts; ${ended}`
      : 'needed before work starts, none issued';
  return ended ?? 'none issued';
}

/** The printable permit, in a new tab so the workspace stays where it was. */
function PrintLink({ permit, label }: { permit: Permit; label?: string }) {
  return (
    <Link
      href={`/permits/${permit.id}`}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
      {label ?? `Print ${permit.number}`}
    </Link>
  );
}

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
                {permit.restored
                  ? '.'
                  : ', with isolations not recorded as removed.'}{' '}
                <PrintLink permit={permit} />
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

/** The equipment isolated for work right now, across the workspace. */
export function PermitsInForceSection({ permits }: { permits: Permit[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Permits in force</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Equipment handed over for work under a permit. These records support
          your lockout/tagout practice; they do not lock anything.
        </p>
        {permits.length ? (
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left">Permits in force</caption>
            <thead>
              <tr>
                <th scope="col">Permit</th>
                <th scope="col">Asset</th>
                <th scope="col">Criticality</th>
                <th scope="col">Work order</th>
                <th scope="col">Issued</th>
                <th scope="col">Isolation</th>
              </tr>
            </thead>
            <tbody>
              {permits.map((permit) => (
                <tr key={permit.id} className="border-t">
                  <th scope="row" className="py-2 font-normal">
                    <PrintLink permit={permit} label={permit.number} />
                  </th>
                  <td>{permit.assetName}</td>
                  <td>
                    {permit.riskClass
                      ? `Class ${permit.riskClass}`
                      : 'Not assessed'}
                  </td>
                  <td>{permit.workOrderTitle}</td>
                  <td>
                    {permit.issuedByName},{' '}
                    <time dateTime={permit.issuedAt}>
                      {when(permit.issuedAt)}
                    </time>
                  </td>
                  <td>
                    {isolatedPoints(permit)} of {permit.isolations.length}{' '}
                    isolated
                    {permit.isolated ? '' : ' - not safe to work'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>No permits in force.</p>
        )}
      </CardContent>
    </Card>
  );
}
