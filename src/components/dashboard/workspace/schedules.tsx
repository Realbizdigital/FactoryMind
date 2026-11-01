'use client';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  Craft,
  MaintenanceSchedule,
  ScheduleRun,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { planSummary } from './assignment';
import { PlannedWorkPanel } from './planned-work';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
/** One step per line; a leading "?" marks an optional step. */
export function parseChecklist(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line.startsWith('?')
        ? { description: line.slice(1).trim(), required: false }
        : { description: line, required: true }
    )
    .filter((step) => step.description);
}
export function describeRun(result: ScheduleRun) {
  const parts = [
    `${result.generated.length} work order${result.generated.length === 1 ? '' : 's'} generated.`,
  ];
  if (result.skippedOccurrences)
    parts.push(
      `${result.skippedOccurrences} missed occurrence${result.skippedOccurrences === 1 ? ' was' : 's were'} skipped.`
    );
  if (result.skippedRetiredAssets)
    parts.push(
      `${result.skippedRetiredAssets} schedule${result.skippedRetiredAssets === 1 ? '' : 's'} for retired assets did not run.`
    );
  if (result.limited)
    parts.push('The account work-order limit stopped generation.');
  return parts.join(' ');
}
export function SchedulesSection({
  assets,
  schedules,
  crafts = [],
  busy,
  perform,
}: {
  assets: Asset[];
  schedules: MaintenanceSchedule[];
  crafts?: Craft[];
  busy: boolean;
  perform: Perform;
}) {
  const assetName = (id: string | null) =>
    id === null
      ? 'no specific asset'
      : (assets.find((asset) => asset.id === id)?.name ?? 'an unlisted asset');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Preventive maintenance schedules</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Schedules open work orders when a due date, less its lead time,
          arrives. Generation runs when you select the button below or when an
          integration calls the run endpoint; nothing runs in the background.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const estimate = String(data.get('estimatedHours') ?? '');
            void perform(async () => {
              await apiRequest('/maintenance-schedules', {
                method: 'POST',
                body: JSON.stringify({
                  title: data.get('title'),
                  assetId: data.get('assetId') || null,
                  maintenanceType: data.get('maintenanceType'),
                  priority: data.get('priority'),
                  intervalDays: Number(data.get('intervalDays')),
                  leadDays: Number(data.get('leadDays') || 0),
                  firstDueAt: new Date(
                    String(data.get('firstDueAt'))
                  ).toISOString(),
                  checklist: parseChecklist(
                    String(data.get('checklist') || '')
                  ),
                  ...(data.get('craft') ? { craft: data.get('craft') } : {}),
                  ...(estimate ? { estimatedHours: Number(estimate) } : {}),
                }),
              });
              form.reset();
            }, 'Maintenance schedule created.');
          }}
        >
          <div>
            <Label htmlFor="schedule-title">Planned task</Label>
            <Input id="schedule-title" name="title" required maxLength={160} />
          </div>
          <div>
            <Label htmlFor="schedule-asset">Scheduled asset</Label>
            <select id="schedule-asset" name="assetId" className={selectClass}>
              <option value="">No specific asset</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="schedule-type">Planned work type</Label>
            <select
              id="schedule-type"
              name="maintenanceType"
              className={selectClass}
              defaultValue="preventive"
            >
              <option value="preventive">Preventive</option>
              <option value="inspection">Inspection</option>
            </select>
          </div>
          <div>
            <Label htmlFor="schedule-interval">Repeat every (days)</Label>
            <Input
              id="schedule-interval"
              name="intervalDays"
              type="number"
              min={1}
              max={3650}
              required
              defaultValue={30}
            />
          </div>
          <div>
            <Label htmlFor="schedule-lead">Open this many days early</Label>
            <Input
              id="schedule-lead"
              name="leadDays"
              type="number"
              min={0}
              max={365}
              defaultValue={0}
            />
          </div>
          <div>
            <Label htmlFor="schedule-first">First due (your timezone)</Label>
            <Input
              id="schedule-first"
              name="firstDueAt"
              type="datetime-local"
              required
            />
          </div>
          <div>
            <Label htmlFor="schedule-priority">Planned priority</Label>
            <select
              id="schedule-priority"
              name="priority"
              className={selectClass}
              defaultValue="medium"
            >
              {['low', 'medium', 'high', 'critical'].map((priority) => (
                <option key={priority}>{priority}</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="schedule-craft">Planned craft</Label>
            <select
              id="schedule-craft"
              name="craft"
              className={selectClass}
              defaultValue=""
            >
              <option value="">No particular craft</option>
              {crafts
                .filter((craft) => craft.active)
                .map((craft) => (
                  <option key={craft.id}>{craft.name}</option>
                ))}
            </select>
          </div>
          <div>
            <Label htmlFor="schedule-estimate">Planned hours per order</Label>
            <Input
              id="schedule-estimate"
              name="estimatedHours"
              type="number"
              min={0.01}
              max={10000}
              step="any"
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="schedule-checklist">
              Checklist steps (one per line; start with ? if optional)
            </Label>
            <Textarea
              id="schedule-checklist"
              name="checklist"
              maxLength={10000}
              placeholder={'Check guards\n? Photograph gauges'}
            />
          </div>
          <Button className="self-end" disabled={busy}>
            Create schedule
          </Button>
        </form>
        <Button
          variant="outline"
          disabled={busy || !schedules.some((value) => value.active)}
          onClick={() =>
            perform(
              () =>
                apiRequest<ScheduleRun>('/maintenance-schedules/run', {
                  method: 'POST',
                }),
              (result) => describeRun(result as ScheduleRun)
            )
          }
        >
          Generate due work orders
        </Button>
        <ul className="space-y-2">
          {schedules.map((value) => (
            <li
              key={value.id}
              className="flex flex-wrap items-center gap-3 rounded border p-3"
            >
              <span className="min-w-0 flex-1 break-words text-sm">
                <span className="font-medium">{value.title}</span> -{' '}
                {value.maintenanceType} every {value.intervalDays} day
                {value.intervalDays === 1 ? '' : 's'} on{' '}
                {assetName(value.assetId)}.{' '}
                {value.active ? 'Next due ' : 'Paused; next due '}
                <time dateTime={value.nextDueAt}>
                  {new Date(value.nextDueAt).toLocaleString()}
                </time>
                {value.leadDays
                  ? `, opened ${value.leadDays} day${value.leadDays === 1 ? '' : 's'} early`
                  : ''}
                .
                {value.checklist?.length
                  ? ` ${value.checklist.length} checklist step${value.checklist.length === 1 ? '' : 's'}.`
                  : ''}
                {planSummary(value)
                  ? ` Each order: ${planSummary(value)}.`
                  : ''}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  perform(
                    () =>
                      apiRequest(`/maintenance-schedules/${value.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          active: !value.active,
                          version: value.version,
                        }),
                      }),
                    value.active ? 'Schedule paused.' : 'Schedule resumed.'
                  )
                }
              >
                {value.active ? 'Pause' : 'Resume'} {value.title}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  perform(
                    () =>
                      apiRequest(`/maintenance-schedules/${value.id}`, {
                        method: 'DELETE',
                        body: JSON.stringify({ version: value.version }),
                      }),
                    'Schedule deleted. Its generated work orders remain.'
                  )
                }
              >
                Delete {value.title}
              </Button>
              <PlannedWorkPanel
                path={`/maintenance-schedules/${value.id}`}
                plan={value}
                noun="Planned"
                crafts={crafts}
                busy={busy}
                perform={perform}
              />
            </li>
          ))}
        </ul>
        {!schedules.length && <p>No maintenance schedules yet.</p>}
      </CardContent>
    </Card>
  );
}
