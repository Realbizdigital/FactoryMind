'use client';
import { apiRequest } from '@/lib/api-client';
import type { Asset, Craft, MeterPlan } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { planSummary } from './assignment';
import { PlannedWorkPanel } from './planned-work';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const number = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Service by usage: every N run hours, cycles or strokes reported in telemetry. */
export function MeterPlansSection({
  assets,
  plans,
  crafts = [],
  busy,
  perform,
}: {
  assets: Asset[];
  plans: MeterPlan[];
  crafts?: Craft[];
  busy: boolean;
  perform: Perform;
}) {
  const names = new Map(assets.map((asset) => [asset.id, asset.name]));
  const usable = assets.filter((asset) => asset.status !== 'retired');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Usage-based maintenance</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Opens a work order when a counter the asset reports in telemetry (run
          hours, cycles, strokes) reaches the next service point, minus the
          lead. Leave the first service point empty to start one interval after
          the latest reading.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const nextDue = String(data.get('nextDue') ?? '');
            const estimate = String(data.get('estimatedHours') ?? '');
            void perform(async () => {
              await apiRequest('/meter-plans', {
                method: 'POST',
                body: JSON.stringify({
                  assetId: data.get('assetId'),
                  title: data.get('title'),
                  maintenanceType: data.get('maintenanceType'),
                  metric: data.get('metric'),
                  interval: Number(data.get('interval')),
                  lead: Number(data.get('lead') || 0),
                  ...(nextDue ? { nextDue: Number(nextDue) } : {}),
                  ...(data.get('craft') ? { craft: data.get('craft') } : {}),
                  ...(estimate ? { estimatedHours: Number(estimate) } : {}),
                }),
              });
              form.reset();
            }, 'Usage-based plan created.');
          }}
        >
          <div>
            <Label htmlFor="meter-asset">Metered asset</Label>
            <select
              id="meter-asset"
              name="assetId"
              required
              className={selectClass}
            >
              {usable.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="meter-title">Service task</Label>
            <Input id="meter-title" name="title" required maxLength={160} />
          </div>
          <div>
            <Label htmlFor="meter-type">Service type</Label>
            <select
              id="meter-type"
              name="maintenanceType"
              className={selectClass}
            >
              <option value="preventive">Preventive</option>
              <option value="inspection">Inspection</option>
            </select>
          </div>
          <div>
            <Label htmlFor="meter-metric">Counter reading key</Label>
            <Input
              id="meter-metric"
              name="metric"
              required
              maxLength={64}
              placeholder="run_hours"
            />
          </div>
          <div>
            <Label htmlFor="meter-interval">Every (counter units)</Label>
            <Input
              id="meter-interval"
              name="interval"
              type="number"
              min="0.001"
              step="any"
              required
            />
          </div>
          <div>
            <Label htmlFor="meter-lead">Open early by (units)</Label>
            <Input
              id="meter-lead"
              name="lead"
              type="number"
              min="0"
              step="any"
              defaultValue={0}
            />
          </div>
          <div>
            <Label htmlFor="meter-next">First service at (optional)</Label>
            <Input
              id="meter-next"
              name="nextDue"
              type="number"
              min="0"
              step="any"
            />
          </div>
          <div>
            <Label htmlFor="meter-craft">Service craft</Label>
            <select
              id="meter-craft"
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
            <Label htmlFor="meter-estimate">Service hours estimate</Label>
            <Input
              id="meter-estimate"
              name="estimatedHours"
              type="number"
              min={0.01}
              max={10000}
              step="any"
            />
          </div>
          <Button className="self-end" disabled={busy || !usable.length}>
            Create usage-based plan
          </Button>
        </form>
        <ul className="space-y-2">
          {plans.map((plan) => (
            <li
              key={plan.id}
              className="flex flex-wrap items-center gap-3 rounded border p-3 text-sm"
            >
              <span className="min-w-0 flex-1 break-words">
                {plan.title} on {names.get(plan.assetId) ?? 'asset'}: every{' '}
                {number(plan.interval)} {plan.metric}, next at{' '}
                {number(plan.nextDue)}.{' '}
                {plan.lastValue === null
                  ? 'No reading yet.'
                  : `Last reading ${number(plan.lastValue)} (${plan.usedPercent}% of the interval used).`}
                {planSummary(plan) ? ` Each order: ${planSummary(plan)}.` : ''}
                {plan.active ? '' : ' Paused.'}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  perform(
                    () =>
                      apiRequest(`/meter-plans/${plan.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          active: !plan.active,
                          version: plan.version,
                        }),
                      }),
                    plan.active ? 'Plan paused.' : 'Plan resumed.'
                  )
                }
              >
                {plan.active ? 'Pause' : 'Resume'} {plan.title}
              </Button>
              <PlannedWorkPanel
                path={`/meter-plans/${plan.id}`}
                plan={plan}
                noun="Service"
                crafts={crafts}
                busy={busy}
                perform={perform}
              />
            </li>
          ))}
        </ul>
        {!plans.length && <p className="text-sm">No usage-based plans yet.</p>}
      </CardContent>
    </Card>
  );
}
