'use client';
import { apiRequest } from '@/lib/api-client';
import type { Craft, Technician, WorkOrder } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const hours = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
/** Browsers without a week picker show a text field, so the format is checked there too. */
export const WEEK_PATTERN = '\\d{4}-W\\d{2}';

/** A technician with the crafts they hold, so planners pick someone who can do the work. */
export function technicianLabel(technician: Technician) {
  return technician.crafts.length
    ? `${technician.name} (${technician.crafts.join(', ')})`
    : technician.name;
}

/** The craft the work needs and the hours planned, or an empty string. */
export function planSummary(
  order: Pick<WorkOrder, 'craft' | 'estimatedHours'>
) {
  return [
    order.craft,
    order.estimatedHours == null
      ? null
      : `${hours(order.estimatedHours)} h estimated`,
  ]
    .filter(Boolean)
    .join(' - ');
}

/** Who has the work, the craft it needs, the hours and the week planned, in one line. */
export function assignmentSummary(
  order: Pick<
    WorkOrder,
    'assigneeName' | 'craft' | 'estimatedHours' | 'scheduledWeek'
  >
) {
  return [
    order.assigneeName ? `Assigned to ${order.assigneeName}` : 'Unassigned',
    planSummary(order),
    order.scheduledWeek ? `week ${order.scheduledWeek}` : null,
  ]
    .filter(Boolean)
    .join(' - ');
}

/** Assignee, craft, estimate and scheduled week for one work order. */
export function AssignmentPanel({
  order,
  technicians,
  crafts,
  busy,
  perform,
}: {
  order: WorkOrder;
  technicians: Technician[];
  crafts: Craft[];
  busy: boolean;
  perform: Perform;
}) {
  const prefix = 'assignment-' + order.id;
  // Inactive technicians and retired crafts stay selectable where they are already set.
  const people = technicians.filter(
    (technician) => technician.active || technician.id === order.assigneeId
  );
  const trades = crafts.filter(
    (craft) => craft.active || craft.name === order.craft
  );
  return (
    <details className="rounded border p-2 text-sm">
      <summary className="cursor-pointer">Assignment for {order.title}</summary>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const estimate = String(data.get('estimatedHours') ?? '');
          void perform(
            () =>
              apiRequest(`/work-orders/${order.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  assigneeId: data.get('assigneeId') || null,
                  craft: data.get('craft') || null,
                  estimatedHours: estimate === '' ? null : Number(estimate),
                  scheduledWeek: data.get('scheduledWeek') || null,
                  version: order.version,
                }),
              }),
            'Assignment saved.'
          );
        }}
      >
        <div>
          <Label htmlFor={`${prefix}-assignee`}>
            Assignee for {order.title}
          </Label>
          <select
            id={`${prefix}-assignee`}
            name="assigneeId"
            defaultValue={order.assigneeId ?? ''}
            className={selectClass}
          >
            <option value="">Unassigned</option>
            {people.map((technician) => (
              <option key={technician.id} value={technician.id}>
                {technicianLabel(technician)}
                {technician.active ? '' : ' - inactive'}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`${prefix}-craft`}>Craft for {order.title}</Label>
          <select
            id={`${prefix}-craft`}
            name="craft"
            defaultValue={order.craft ?? ''}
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
            Estimated hours for {order.title}
          </Label>
          <Input
            id={`${prefix}-estimate`}
            name="estimatedHours"
            type="number"
            min={0.01}
            max={10000}
            step="any"
            defaultValue={order.estimatedHours ?? ''}
          />
        </div>
        <div>
          <Label htmlFor={`${prefix}-week`}>
            Scheduled week for {order.title}
          </Label>
          <Input
            id={`${prefix}-week`}
            name="scheduledWeek"
            type="week"
            pattern={WEEK_PATTERN}
            placeholder="2026-W46"
            defaultValue={order.scheduledWeek ?? ''}
          />
        </div>
        <Button className="self-end" disabled={busy}>
          Save assignment
        </Button>
      </form>
    </details>
  );
}
