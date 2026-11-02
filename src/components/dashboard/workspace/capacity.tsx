'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  CapacityCell,
  CapacityReport,
  LevelResult,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const hours = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 1 });
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;
/** Warnings shown before the rest are summarised in a count. */
const WARNINGS_SHOWN = 8;

/** What levelling would do, or did, in plain sentences. */
export function describeLevelling(result: LevelResult) {
  const either = (count: number, one: string, many: string) =>
    count === 1 ? one : many;
  const moved = result.changes.length;
  const parts = [
    moved
      ? `${plural(moved, 'work order')} ${result.applied ? 'moved' : 'would move'}.`
      : 'Every levelled order already fits its week.',
  ];
  const { unplaced, late } = result;
  if (unplaced.length)
    parts.push(`${plural(unplaced.length, 'order')} could not be placed.`);
  if (late)
    parts.push(
      `${plural(late, 'order')} ${either(late, 'lands after its due week', 'land after their due weeks')}.`
    );
  const stays = (count: number) =>
    either(count, 'stays where it is', 'stay where they are');
  const { unestimated, inactiveAssignee, overLimit } = result.skipped;
  if (unestimated)
    parts.push(
      `${plural(unestimated, 'order')} without an estimate ${stays(unestimated)}.`
    );
  if (inactiveAssignee)
    parts.push(
      `${plural(inactiveAssignee, 'order')} assigned to inactive technicians ${stays(inactiveAssignee)}.`
    );
  if (overLimit)
    parts.push(
      `${plural(overLimit, 'less urgent order')} ${either(overLimit, 'waits', 'wait')} for the next run.`
    );
  return parts.join(' ');
}

const weekLabel = (week: string) => week.replace(/^\d{4}-/, '');
const dayLabel = (date: string) =>
  new Date(date + 'T00:00:00Z').toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

function LoadCell({ cell }: { cell: CapacityCell }) {
  return (
    <td
      className={`whitespace-nowrap px-2 py-1 text-right ${cell.overloaded ? 'bg-destructive/10 font-semibold text-destructive' : ''}`}
    >
      {cell.availableHours === null
        ? `${hours(cell.plannedHours)} h`
        : `${hours(cell.plannedHours)} / ${hours(cell.availableHours)} h`}
      {cell.overloaded && cell.availableHours !== null && (
        <span className="block text-xs">
          over by {hours(cell.plannedHours - cell.availableHours)} h
        </span>
      )}
    </td>
  );
}

/** Planned against available hours, one row per craft or person, one column per week. */
function LoadTable({
  caption,
  report,
  rows,
}: {
  caption: string;
  report: CapacityReport;
  rows: { key: string; label: string; load: CapacityCell[] }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="text-left font-medium">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="px-2 py-1 text-left">
              Planned / available
            </th>
            {report.weeks.map(({ week, startsOn }) => (
              <th key={week} scope="col" className="px-2 py-1 text-right">
                <abbr title={week}>{weekLabel(week)}</abbr>
                <span className="block text-xs font-normal text-muted-foreground">
                  {dayLabel(startsOn)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t">
              <th scope="row" className="px-2 py-1 text-left font-normal">
                {row.label}
              </th>
              {row.load.map((cell) => (
                <LoadCell key={cell.week} cell={cell} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function craftRows(report: CapacityReport) {
  return [
    ...report.crafts.map((row) => ({
      key: `craft:${row.craft ?? ''}`,
      label:
        row.craft === null
          ? 'No particular craft'
          : `${row.craft}${row.active ? '' : ' (retired)'}`,
      load: row.load,
    })),
    { key: 'crew', label: 'Whole crew', load: report.totals },
  ];
}

function Backlog({ report }: { report: CapacityReport }) {
  const { backlog, later } = report;
  return (
    <p className="text-sm">
      Unscheduled backlog: {plural(backlog.orders, 'open order')},{' '}
      {hours(backlog.estimatedHours)} h estimated
      {backlog.crewWeeks === null
        ? '.'
        : `, ${hours(backlog.crewWeeks)} crew-weeks.`}
      {backlog.crafts.length > 0 &&
        ` ${backlog.crafts
          .map(
            (row) =>
              `${row.craft ?? 'No particular craft'}: ${hours(row.estimatedHours)} h${row.crewWeeks === null ? ', no capacity' : ` (${hours(row.crewWeeks)} weeks)`}`
          )
          .join('; ')}.`}
      {later.orders > 0 &&
        ` ${plural(later.orders, 'order')} (${hours(later.estimatedHours)} h) ${later.orders === 1 ? 'is' : 'are'} scheduled after these weeks.`}
    </p>
  );
}

/**
 * The weekly load board: each craft's, technician's and the crew's hours against the work
 * scheduled each week, and levelling, which proposes a schedule within capacity first.
 */
export function CapacitySection({
  capacity,
  canLevel,
  busy,
  perform,
}: {
  capacity: CapacityReport | null;
  canLevel: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const [weeks, setWeeks] = useState('4');
  // A proposal belongs to the board it was made from; a refreshed board drops it.
  const [proposal, setProposal] = useState<{
    base: CapacityReport | null;
    result: LevelResult;
  } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const current = proposal?.base === capacity ? proposal.result : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Weekly load and levelling</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Hours each craft, technician and the whole crew have each week against
          the estimated hours of open work scheduled in it. A technician&apos;s
          hours are shared equally among the crafts they hold; work with no
          particular craft can go to anyone. Weeks run Monday to Sunday (UTC).
        </p>
        {capacity && (
          <>
            {/* Without a crew every week has 0 hours, so the tables would say nothing. */}
            {capacity.technicians.length === 0 ? (
              <p className="text-sm">
                No technician has hours yet. Add technicians with their weekly
                hours, then give work orders a craft, an estimate and a week.
              </p>
            ) : (
              <>
                <LoadTable
                  caption="Load by craft"
                  report={capacity}
                  rows={craftRows(capacity)}
                />
                <LoadTable
                  caption="Load by technician"
                  report={capacity}
                  rows={capacity.technicians.map((row) => ({
                    key: row.id,
                    label: row.active ? row.name : `${row.name} (inactive)`,
                    load: row.load,
                  }))}
                />
              </>
            )}
            <Backlog report={capacity} />
            {capacity.warnings.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">Needs attention</p>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {capacity.warnings.slice(0, WARNINGS_SHOWN).map((warning) => (
                    <li
                      key={[
                        warning.code,
                        warning.week,
                        warning.craft,
                        warning.technicianId,
                      ].join(':')}
                    >
                      {warning.message}
                    </li>
                  ))}
                </ul>
                {capacity.warnings.length > WARNINGS_SHOWN && (
                  <p className="text-xs text-muted-foreground">
                    {plural(
                      capacity.warnings.length - WARNINGS_SHOWN,
                      'more warning'
                    )}
                    .
                  </p>
                )}
              </div>
            )}
          </>
        )}
        {canLevel && (
          <form
            className="grid gap-3 sm:grid-cols-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const base = capacity;
              setPreviewing(true);
              setError('');
              try {
                const result = await apiRequest<LevelResult>(
                  '/planning/schedule/level',
                  {
                    method: 'POST',
                    body: JSON.stringify({ weeks: Number(weeks) }),
                  }
                );
                setProposal({ base, result });
              } catch (cause) {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'The levelling proposal could not load.'
                );
              } finally {
                setPreviewing(false);
              }
            }}
          >
            <div>
              <Label htmlFor="level-weeks">Weeks to level</Label>
              <select
                id="level-weeks"
                className={selectClass}
                value={weeks}
                onChange={(event) => {
                  setWeeks(event.target.value);
                  setProposal(null);
                }}
              >
                {Array.from({ length: 12 }, (_, index) => (
                  <option key={index} value={index + 1}>
                    {plural(index + 1, 'week')}
                  </option>
                ))}
              </select>
            </div>
            <Button className="self-end" disabled={busy || previewing}>
              {previewing ? 'Proposing...' : 'Preview levelling'}
            </Button>
          </form>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {current && (
          <div className="space-y-3 rounded border p-3">
            <p className="text-sm">{describeLevelling(current)}</p>
            {current.changes.length > 0 && (
              <ul className="space-y-1 text-sm">
                {current.changes.map((change) => (
                  <li key={change.workOrderId} className="break-words">
                    {change.title} ({change.priority},{' '}
                    {change.riskClass && `class ${change.riskClass} asset, `}
                    {hours(change.estimatedHours)} h):{' '}
                    {change.fromWeek ?? 'no week'} to{' '}
                    {change.toWeek ?? 'no week'}
                    {change.late ? ', after its due week' : ''}
                  </li>
                ))}
              </ul>
            )}
            {current.unplaced.length > 0 && (
              <ul className="space-y-1 text-sm">
                {current.unplaced.map((item) => (
                  <li key={item.workOrderId} className="break-words">
                    {item.title} ({hours(item.estimatedHours)} h):{' '}
                    {item.reason === 'too_large'
                      ? 'more hours than its craft, assignee or the crew has in a week'
                      : 'more urgent work fills every week it could use'}
                  </li>
                ))}
              </ul>
            )}
            <LoadTable
              caption="Load by craft after levelling"
              report={current.capacity}
              rows={craftRows(current.capacity)}
            />
            <Button
              disabled={busy || !current.changes.length}
              onClick={() =>
                perform(
                  () =>
                    apiRequest<LevelResult>('/planning/schedule/level', {
                      method: 'POST',
                      body: JSON.stringify({
                        weeks: current.weeks.length,
                        apply: true,
                        planId: current.planId,
                      }),
                    }),
                  (result) => describeLevelling(result as LevelResult)
                )
              }
            >
              Apply levelled schedule
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
