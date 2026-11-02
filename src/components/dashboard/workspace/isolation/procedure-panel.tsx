'use client';
import { useCallback, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  EnergyType,
  IsolationPoint,
  IsolationProcedure,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from '../types';
import { energyLabels } from './shared';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';

const POINT_LIMIT = 30;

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
