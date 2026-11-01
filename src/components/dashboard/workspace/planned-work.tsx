'use client';
import { apiRequest } from '@/lib/api-client';
import type { Craft } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';

/**
 * The craft and hours estimate a schedule or meter plan gives each work order it opens.
 * `noun` names the plan in labels ("Planned" or "Service"), so they stay unique on the page.
 */
export function PlannedWorkPanel({
  path,
  plan,
  noun,
  crafts,
  busy,
  perform,
}: {
  /** The PATCH endpoint of the schedule or plan. */
  path: string;
  plan: {
    id: string;
    title: string;
    craft: string | null;
    estimatedHours: number | null;
    version: number;
  };
  noun: 'Planned' | 'Service';
  crafts: Craft[];
  busy: boolean;
  perform: Perform;
}) {
  const prefix = `planned-${plan.id}`;
  // A retired craft stays selectable where it is already set.
  const trades = crafts.filter(
    (craft) => craft.active || craft.name === plan.craft
  );
  return (
    <details className="w-full rounded border p-2 text-sm">
      <summary className="cursor-pointer">
        {noun} work for {plan.title}
      </summary>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const estimate = String(data.get('estimatedHours') ?? '');
          void perform(
            () =>
              apiRequest(path, {
                method: 'PATCH',
                body: JSON.stringify({
                  craft: data.get('craft') || null,
                  estimatedHours: estimate === '' ? null : Number(estimate),
                  version: plan.version,
                }),
              }),
            'Planned work saved. New work orders will use it.'
          );
        }}
      >
        <div>
          <Label htmlFor={`${prefix}-craft`}>
            {noun} craft of {plan.title}
          </Label>
          <select
            id={`${prefix}-craft`}
            name="craft"
            defaultValue={plan.craft ?? ''}
            className={selectClass}
          >
            <option value="">No particular craft</option>
            {trades.map((craft) => (
              <option key={craft.id} value={craft.name}>
                {craft.name}
                {craft.active ? '' : ' (retired)'}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`${prefix}-estimate`}>
            {noun} hours of {plan.title}
          </Label>
          <Input
            id={`${prefix}-estimate`}
            name="estimatedHours"
            type="number"
            min={0.01}
            max={10000}
            step="any"
            defaultValue={plan.estimatedHours ?? ''}
          />
        </div>
        <Button className="self-end" disabled={busy}>
          Save planned work
        </Button>
      </form>
    </details>
  );
}
