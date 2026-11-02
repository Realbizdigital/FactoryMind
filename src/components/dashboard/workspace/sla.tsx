'use client';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  SlaClock,
  SlaReport,
  SlaStats,
  SlaTarget,
  WorkOrder,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const hours = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);
/** Clocks of cancelled orders are not measured, so they get no badge. */
const stateLabels: Record<Exclude<SlaClock['state'], 'cancelled'>, string> = {
  on_track: 'on track',
  at_risk: 'at risk',
  breached: 'breached',
  met: 'met',
};
const stateStyles: Partial<Record<SlaClock['state'], string>> = {
  at_risk: 'border-foreground font-semibold',
  breached:
    'border-destructive bg-destructive/10 font-semibold text-destructive',
};

/**
 * One badge per clock of an order, saying its state in words so it never rests on colour.
 * Running and breached clocks give their due time.
 */
export function SlaBadges({ sla }: { sla: WorkOrder['sla'] | undefined }) {
  const clocks = (['response', 'resolution'] as const).flatMap((kind) => {
    const clock = sla?.[kind];
    if (!clock || clock.state === 'cancelled') return [];
    return [{ kind, clock, label: stateLabels[clock.state] }];
  });
  if (!clocks.length) return null;
  return (
    <p className="flex flex-wrap gap-2 text-xs">
      {clocks.map(({ kind, clock, label }) => (
        <span
          key={kind}
          className={`rounded border px-2 py-0.5 ${stateStyles[clock.state] ?? 'text-muted-foreground'}`}
        >
          {capitalized(kind)} {label}
          {clock.state !== 'met' && (
            <>
              {' '}
              - due{' '}
              <time dateTime={clock.dueAt}>
                {new Date(clock.dueAt).toLocaleString()}
              </time>
            </>
          )}
        </span>
      ))}
    </p>
  );
}

function describe(target: SlaTarget) {
  const parts = [
    target.responseHours !== null &&
      `start within ${hours(target.responseHours)} h`,
    target.resolutionHours !== null &&
      `complete within ${hours(target.resolutionHours)} h`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'no targets';
}
const parseHours = (value: FormDataEntryValue | null) =>
  value === null || String(value).trim() === '' ? null : Number(value);

/**
 * How soon reactive work must be started and completed, by priority. Everyone reads the
 * targets; planners, admins and the owner change them.
 */
export function SlaTargetsSection({
  targets,
  canManage,
  busy,
  perform,
}: {
  targets: SlaTarget[];
  canManage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Service-level targets</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Response is the time from opening a corrective or unclassified work
          order to starting it; resolution is the time to completing it. Hours
          run around the clock. Targets apply to work opened after they are
          saved and to orders whose priority changes. Preventive and inspection
          work is measured against its due date instead. Orders show at risk in
          the last quarter of a target, and each missed target is recorded once.
        </p>
        <ul className="space-y-3">
          {targets.map((target) => {
            const name = capitalized(target.priority);
            return (
              <li key={target.priority} className="text-sm">
                {canManage ? (
                  <form
                    key={target.version}
                    className="grid items-end gap-3 sm:grid-cols-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const data = new FormData(event.currentTarget);
                      void perform(
                        () =>
                          apiRequest(`/sla/targets/${target.priority}`, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              responseHours: parseHours(data.get('response')),
                              resolutionHours: parseHours(
                                data.get('resolution')
                              ),
                              version: target.version,
                            }),
                          }),
                        `${name} targets saved.`
                      );
                    }}
                  >
                    <div>
                      <Label htmlFor={`sla-${target.priority}-response`}>
                        {name} response target (hours)
                      </Label>
                      <Input
                        id={`sla-${target.priority}-response`}
                        name="response"
                        type="number"
                        min={0.25}
                        max={8760}
                        step="any"
                        defaultValue={target.responseHours ?? ''}
                      />
                    </div>
                    <div>
                      <Label htmlFor={`sla-${target.priority}-resolution`}>
                        {name} resolution target (hours)
                      </Label>
                      <Input
                        id={`sla-${target.priority}-resolution`}
                        name="resolution"
                        type="number"
                        min={0.25}
                        max={8760}
                        step="any"
                        defaultValue={target.resolutionHours ?? ''}
                      />
                    </div>
                    <Button variant="outline" disabled={busy}>
                      Save {target.priority} targets
                    </Button>
                  </form>
                ) : (
                  <p>
                    {name}: {describe(target)}.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {canManage && (
          <p className="text-xs text-muted-foreground">
            Leave a field empty for no target. Targets run from 0.25 to 8,760
            hours, and the response target cannot be longer than the resolution
            target.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function met(stats: SlaStats) {
  const decided = stats.met + stats.breached;
  return stats.compliancePercent === null
    ? '-'
    : `${stats.compliancePercent}% (${stats.met} of ${decided})`;
}
const times = (stats: SlaStats) =>
  stats.medianHours === null || stats.p90Hours === null
    ? '-'
    : `${hours(stats.medianHours)} h / ${hours(stats.p90Hours)} h`;
function summary(label: string, stats: SlaStats) {
  const running = stats.running ? `, ${stats.running} running` : '';
  return stats.compliancePercent === null
    ? `${label}: nothing decided yet${running}.`
    : `${label}: ${met(stats)} met${running}.`;
}

function ComplianceTable({
  caption,
  heading,
  rows,
}: {
  caption: string;
  heading: string;
  rows: { key: string; label: string; group: SlaReport['overall'] }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="py-2 text-left">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col">Orders</th>
            <th scope="col">Response met</th>
            <th scope="col">Response median / 90th</th>
            <th scope="col">Resolution met</th>
            <th scope="col">Resolution median / 90th</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, group }) => (
            <tr key={key} className="border-t">
              <th scope="row" className="py-2 font-normal">
                {label}
              </th>
              <td>{group.orders}</td>
              <td>{met(group.response)}</td>
              <td>{times(group.response)}</td>
              <td>{met(group.resolution)}</td>
              <td>{times(group.resolution)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Compliance of the work opened in a window, by priority, month and asset. */
export function SlaComplianceSection({ assets }: { assets: Asset[] }) {
  const [days, setDays] = useState('90');
  const [assetId, setAssetId] = useState('');
  const [report, setReport] = useState<SlaReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const change = () => {
    revision.current++;
    setReport(null);
    setBusy(false);
    setError('');
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>SLA compliance</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Work orders opened in the window that carry a target: how many met
          their response and resolution targets, and the median and 90th
          percentile hours from opening to starting and to completing. Work
          still open past its due time counts as breached.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const current = ++revision.current;
            setBusy(true);
            setError('');
            setReport(null);
            const until = new Date();
            const params = new URLSearchParams({
              since: new Date(
                until.getTime() - Number(days) * 86400000
              ).toISOString(),
              until: until.toISOString(),
            });
            if (assetId) params.set('assetId', assetId);
            try {
              const result = await apiRequest<SlaReport>(
                `/reports/sla?${params}`
              );
              if (current === revision.current) setReport(result);
            } catch (cause) {
              if (current === revision.current)
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'Compliance could not be loaded.'
                );
            } finally {
              if (current === revision.current) setBusy(false);
            }
          }}
        >
          <div>
            <Label htmlFor="sla-range">Compliance window</Label>
            <select
              id="sla-range"
              className={selectClass}
              value={days}
              onChange={(event) => {
                change();
                setDays(event.target.value);
              }}
            >
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last 365 days</option>
            </select>
          </div>
          <div>
            <Label htmlFor="sla-asset">Compliance scope</Label>
            <select
              id="sla-asset"
              className={selectClass}
              value={assetId}
              onChange={(event) => {
                change();
                setAssetId(event.target.value);
              }}
            >
              <option value="">All assets</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <Button className="self-end" disabled={busy}>
            Calculate compliance
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report &&
          (report.overall.orders ? (
            <div className="space-y-3">
              <p role="status">
                {summary('Response', report.overall.response)}{' '}
                {summary('Resolution', report.overall.resolution)}
              </p>
              <ComplianceTable
                caption="Compliance by priority"
                heading="Priority"
                rows={report.byPriority.map((item) => ({
                  key: item.priority,
                  label: capitalized(item.priority),
                  group: item,
                }))}
              />
              <ComplianceTable
                caption="Compliance by month opened"
                heading="Month"
                rows={report.byMonth.map((item) => ({
                  key: item.month,
                  label: item.month,
                  group: item,
                }))}
              />
              <ComplianceTable
                caption="Compliance by asset, most breaches first"
                heading="Asset"
                rows={report.byAsset.map((item) => ({
                  key: item.assetId ?? 'none',
                  label: item.name,
                  group: item,
                }))}
              />
            </div>
          ) : (
            <p role="status">
              No work orders with targets were opened in this window.
            </p>
          ))}
      </CardContent>
    </Card>
  );
}
