'use client';
import { apiRequest } from '@/lib/api-client';
import type { FailureCode, WorkOrder } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Perform } from './types';

const kinds = [
  ['problem', 'Problem', 'problemCode'],
  ['cause', 'Cause', 'causeCode'],
  ['remedy', 'Remedy', 'remedyCode'],
] as const;

/** Problem, cause, remedy and downtime for one work order. */
export function FailureReportPanel({
  order,
  codes,
  busy,
  perform,
}: {
  order: WorkOrder;
  codes: FailureCode[];
  busy: boolean;
  perform: Perform;
}) {
  const failure = order.failure;
  const prefix = 'failure-' + order.id;
  const coded = failure.problemCode
    ? [failure.problemCode, failure.causeCode, failure.remedyCode]
        .filter(Boolean)
        .join(' / ')
    : 'not coded';
  return (
    <details className="rounded border p-2 text-sm">
      <summary className="cursor-pointer">
        Failure report for {order.title} ({coded}
        {failure.downtimeMinutes !== null
          ? `, ${failure.downtimeMinutes} min down`
          : ''}
        )
      </summary>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const value = (name: string) => String(data.get(name) ?? '') || null;
          const downtime = String(data.get('downtimeMinutes') ?? '');
          void perform(
            () =>
              apiRequest(`/work-orders/${order.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  problemCode: value('problemCode'),
                  causeCode: value('causeCode'),
                  remedyCode: value('remedyCode'),
                  downtimeMinutes: downtime === '' ? null : Number(downtime),
                  version: order.version,
                }),
              }),
            'Failure report saved.'
          );
        }}
      >
        {kinds.map(([kind, label, field]) => {
          const current = failure[field];
          const options = codes.filter(
            (code) =>
              code.kind === kind && (code.active || code.code === current)
          );
          return (
            <div key={kind}>
              <Label htmlFor={`${prefix}-${kind}`}>{label}</Label>
              <select
                id={`${prefix}-${kind}`}
                name={field}
                defaultValue={current ?? ''}
                className="w-full rounded-md border bg-background p-2 text-sm"
              >
                <option value="">Not recorded</option>
                {options.map((code) => (
                  <option key={code.code} value={code.code}>
                    {code.code} - {code.label}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
        <div>
          <Label htmlFor={`${prefix}-downtime`}>Downtime (minutes)</Label>
          <Input
            id={`${prefix}-downtime`}
            name="downtimeMinutes"
            type="number"
            min={0}
            max={527040}
            step="any"
            defaultValue={failure.downtimeMinutes ?? ''}
          />
        </div>
        <Button disabled={busy}>Save failure report</Button>
      </form>
    </details>
  );
}
