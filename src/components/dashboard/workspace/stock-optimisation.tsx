'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  AppliedOptimisation,
  PartOptimisation,
  StockOptimisation,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const PAGE = 100;
const HISTORIES = [
  ['month:12', 'Last 12 months, by month'],
  ['month:24', 'Last 24 months, by month'],
  ['month:36', 'Last 36 months, by month'],
  ['week:26', 'Last 26 weeks, by week'],
  ['week:52', 'Last 52 weeks, by week'],
  ['week:104', 'Last 104 weeks, by week'],
] as const;
type Setting = 'reorderPoint' | 'reorderQuantity';
const quantity = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 3 });
const money = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const percent = (value: number | null) =>
  value === null ? 'off' : `${(value * 100).toFixed(1)}%`;
const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const change = (from: number, to: number | null) =>
  to === null || to === from
    ? quantity(from)
    : `${quantity(from)} → ${quantity(to)}`;

/** The analysis query for the form, or why it cannot be sent. */
function analysisQuery(form: {
  history: string;
  leadTimeDays: string;
  servicePercent: string;
  orderingCost: string;
  holdingPercent: string;
  abc: string;
  changedOnly: boolean;
}): URLSearchParams | string {
  const leadTimeDays = Number(form.leadTimeDays);
  const service = Number(form.servicePercent);
  const orderingCost = Number(form.orderingCost);
  const holding = Number(form.holdingPercent);
  if (!Number.isInteger(leadTimeDays) || leadTimeDays < 1 || leadTimeDays > 365)
    return 'Enter a supplier lead time of 1 to 365 whole days.';
  if (!(service >= 80 && service <= 99.9))
    return 'Enter a service level from 80% to 99.9%.';
  if (!(orderingCost > 0 && orderingCost <= 1e6))
    return 'Enter a cost per order above 0, up to 1,000,000.';
  if (!(holding >= 1 && holding <= 100))
    return 'Enter a holding cost from 1% to 100% of the unit cost a year.';
  const [period, periods] = form.history.split(':');
  const query = new URLSearchParams({
    period,
    periods,
    leadTimeDays: String(leadTimeDays),
    serviceLevel: String(Number((service / 100).toFixed(4))),
    orderingCost: String(orderingCost),
    holdingRate: String(Number((holding / 100).toFixed(4))),
    limit: String(PAGE),
  });
  if (form.abc) query.set('abc', form.abc);
  if (form.changedOnly) query.set('changed', 'true');
  return query;
}

function appliedText(result: AppliedOptimisation) {
  const parts = [
    `Applied recommendations to ${plural(result.changed.length, 'part')}.`,
  ];
  if (result.unchanged.length)
    parts.push(
      `${plural(result.unchanged.length, 'part')} already had the recommended settings.`
    );
  if (result.reorderNeeded)
    parts.push(
      `${plural(result.reorderNeeded, 'part')} now need${result.reorderNeeded === 1 ? 's' : ''} ordering: draft an order from the reorder suggestions under Purchase orders.`
    );
  return parts.join(' ');
}

/**
 * Spare-parts stock optimisation: ABC and XYZ classes, and reorder points and order
 * quantities recommended from the stock ledger beside the current settings.
 */
export function StockOptimisationSection({
  canApply,
  busy,
  perform,
}: {
  canApply: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const [form, setForm] = useState({
    history: 'month:12',
    leadTimeDays: '14',
    servicePercent: '95',
    orderingCost: '50',
    holdingPercent: '25',
    abc: '',
    changedOnly: false,
  });
  const [settings, setSettings] = useState<Setting[]>([
    'reorderPoint',
    'reorderQuantity',
  ]);
  const [report, setReport] = useState<StockOptimisation | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const edit = (patch: Partial<typeof form>) => {
    revision.current++;
    setForm((current) => ({ ...current, ...patch }));
    setReport(null);
    setSelected([]);
    setLoading(false);
    setError('');
  };

  const load = async (offset: number) => {
    const query = analysisQuery(form);
    if (typeof query === 'string') {
      setError(query);
      return;
    }
    query.set('offset', String(offset));
    const current = ++revision.current;
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<StockOptimisation>(
        '/inventory/optimisation?' + query
      );
      if (current === revision.current) {
        setReport(result);
        setSelected([]);
      }
    } catch (cause) {
      if (current === revision.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The stock optimisation could not be loaded.'
        );
    } finally {
      if (current === revision.current) setLoading(false);
    }
  };
  const analyse = (event: FormEvent) => {
    event.preventDefault();
    void load(0);
  };
  const apply = async () => {
    if (!report) return;
    const parts = report.items
      .filter((item) => selected.includes(item.partId))
      .map((item) => ({ partId: item.partId, version: item.version }));
    await perform(
      () =>
        apiRequest<AppliedOptimisation>('/inventory/optimisation/apply', {
          method: 'POST',
          body: JSON.stringify({
            parameters: report.parameters,
            settings,
            parts,
          }),
        }),
      (result) => appliedText(result as AppliedOptimisation)
    );
    // Applied or refused, the reviewed versions are spent: show the parts as they are.
    // Applied parts leave a list of changes only, so it restarts rather than skip parts.
    await load(form.changedOnly ? 0 : report.offset);
  };
  const changeable =
    report?.items.filter((item) => item.changes).map((item) => item.partId) ??
    [];
  const toggleSetting = (setting: Setting, on: boolean) =>
    setSettings((current) =>
      on
        ? [...current.filter((item) => item !== setting), setting]
        : current.filter((item) => item !== setting)
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Spare-parts stock optimisation</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Recommends reorder points and order quantities from what work orders
          actually used. A part is reordered when stock plus what is on order
          falls to its reorder point; the recommendation covers demand over the
          supplier lead time plus safety stock for the service level, and orders
          the economic order quantity, which balances the cost of ordering
          against the cost of holding stock. Parts are classed A, B or C by
          annual usage value and X, Y or Z by how steady their demand is.
        </p>
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={analyse}>
          <div>
            <Label htmlFor="optimisation-history">Demand history</Label>
            <select
              id="optimisation-history"
              className={selectClass}
              value={form.history}
              onChange={(event) => edit({ history: event.target.value })}
            >
              {HISTORIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="optimisation-lead-time">
              Supplier lead time (days)
            </Label>
            <Input
              id="optimisation-lead-time"
              type="number"
              min="1"
              max="365"
              step="1"
              value={form.leadTimeDays}
              onChange={(event) => edit({ leadTimeDays: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="optimisation-service">Service level (%)</Label>
            <Input
              id="optimisation-service"
              type="number"
              min="80"
              max="99.9"
              step="0.1"
              value={form.servicePercent}
              onChange={(event) => edit({ servicePercent: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="optimisation-ordering-cost">Cost per order</Label>
            <Input
              id="optimisation-ordering-cost"
              type="number"
              min="0.01"
              step="any"
              value={form.orderingCost}
              onChange={(event) => edit({ orderingCost: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="optimisation-holding">
              Holding cost (% of unit cost a year)
            </Label>
            <Input
              id="optimisation-holding"
              type="number"
              min="1"
              max="100"
              step="any"
              value={form.holdingPercent}
              onChange={(event) => edit({ holdingPercent: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="optimisation-abc">ABC class shown</Label>
            <select
              id="optimisation-abc"
              className={selectClass}
              value={form.abc}
              onChange={(event) => edit({ abc: event.target.value })}
            >
              <option value="">All classes</option>
              {['A', 'B', 'C'].map((value) => (
                <option key={value} value={value}>
                  Class {value}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="optimisation-changed"
              type="checkbox"
              checked={form.changedOnly}
              onChange={(event) => edit({ changedOnly: event.target.checked })}
            />
            <Label htmlFor="optimisation-changed">
              Only parts whose settings would change
            </Label>
          </div>
          <Button className="self-end" disabled={loading}>
            {loading ? 'Analysing...' : 'Analyse spare-parts stock'}
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <OptimisationResult
            report={report}
            selectable={canApply}
            selected={selected}
            onSelect={(partId, on) =>
              setSelected((current) =>
                on
                  ? [...current, partId]
                  : current.filter((id) => id !== partId)
              )
            }
            onPage={(offset) => void load(offset)}
            loading={loading}
          />
        )}
        {report && canApply && changeable.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <input
                id="optimisation-write-point"
                type="checkbox"
                checked={settings.includes('reorderPoint')}
                onChange={(event) =>
                  toggleSetting('reorderPoint', event.target.checked)
                }
              />
              <Label htmlFor="optimisation-write-point">
                Write reorder points
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="optimisation-write-quantity"
                type="checkbox"
                checked={settings.includes('reorderQuantity')}
                onChange={(event) =>
                  toggleSetting('reorderQuantity', event.target.checked)
                }
              />
              <Label htmlFor="optimisation-write-quantity">
                Write reorder quantities
              </Label>
            </div>
            <Button
              variant="outline"
              disabled={busy || loading}
              onClick={() => setSelected(changeable)}
            >
              Select every change shown
            </Button>
            <Button
              disabled={busy || loading || !selected.length || !settings.length}
              onClick={() => void apply()}
            >
              Apply to {plural(selected.length, 'selected part')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function OptimisationResult({
  report,
  selectable,
  selected,
  onSelect,
  onPage,
  loading,
}: {
  report: StockOptimisation;
  selectable: boolean;
  selected: string[];
  onSelect: (partId: string, on: boolean) => void;
  onPage: (offset: number) => void;
  loading: boolean;
}) {
  const { summary, parameters, items } = report;
  const period = parameters.period;
  const classes = (['A', 'B', 'C'] as const).map(
    (abc) =>
      `${abc}: ${plural(summary.classes[abc].parts, 'part')} (${money(summary.classes[abc].annualUsageValue)})`
  );
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {plural(summary.parts, 'active part')} analysed over{' '}
        {plural(parameters.periods, period)} to{' '}
        {new Date(parameters.until).toLocaleDateString()}: {summary.recommended}{' '}
        with a recommendation, {summary.noDemand} without demand and{' '}
        {summary.shortHistory} with too short a history. Annual usage value{' '}
        {money(summary.annualUsageValue)}; {classes.join(', ')}.{' '}
        {plural(summary.changes, 'recommendation')} would change settings.{' '}
        {plural(summary.reorderNeeded.current, 'part')} need ordering now, and{' '}
        {summary.reorderNeeded.recommended} would with every recommendation
        applied.
      </p>
      <table className="text-left text-sm">
        <caption className="py-2 text-left">
          Parts by usage value (ABC) and demand variability (XYZ)
        </caption>
        <thead>
          <tr>
            <th scope="col">Class</th>
            <th scope="col">X: steady</th>
            <th scope="col">Y: variable</th>
            <th scope="col">Z: erratic</th>
          </tr>
        </thead>
        <tbody>
          {(['A', 'B', 'C'] as const).map((abc) => (
            <tr key={abc} className="border-t">
              <th scope="row" className="pr-4 font-normal">
                {abc}
              </th>
              {(['X', 'Y', 'Z'] as const).map((xyz) => (
                <td key={xyz} className="pr-4">
                  {summary.matrix[`${abc}${xyz}`]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {items.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left">
              Parts {report.offset + 1}-{report.offset + items.length} of{' '}
              {report.total}, highest usage value first
            </caption>
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col">Class</th>
                <th scope="col">Demand per {period}</th>
                <th scope="col">Lead-time demand</th>
                <th scope="col">Reorder point</th>
                <th scope="col">Reorder quantity</th>
                <th scope="col">Service level</th>
                <th scope="col">After applying</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <PartRow
                  key={item.partId}
                  item={item}
                  selectable={selectable}
                  selected={selected.includes(item.partId)}
                  onSelect={onSelect}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm">No parts match.</p>
      )}
      {report.total > PAGE && (
        <div className="flex gap-3">
          <Button
            variant="outline"
            disabled={loading || report.offset === 0}
            onClick={() => onPage(Math.max(0, report.offset - PAGE))}
          >
            Previous parts
          </Button>
          <Button
            variant="outline"
            disabled={loading || report.offset + PAGE >= report.total}
            onClick={() => onPage(report.offset + PAGE)}
          >
            Next parts
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Demand is what work orders used, net of returns; counts and receipts are
        not demand. Slow movers counted in whole units use a Poisson model,
        other parts the normal approximation. Service level is the chance that a
        replenishment arrives before stock runs out, now and with the
        recommendation. Parts need 6 whole {period}s of history, and parts
        without demand keep their settings.
      </p>
    </div>
  );
}

function PartRow({
  item,
  selectable,
  selected,
  onSelect,
}: {
  item: PartOptimisation;
  selectable: boolean;
  selected: boolean;
  onSelect: (partId: string, on: boolean) => void;
}) {
  const { demand, recommended, current } = item;
  const id = 'optimise-' + item.partId;
  return (
    <tr className="border-t align-top">
      <th scope="row" className="py-2 font-normal">
        {selectable && item.changes ? (
          <span className="flex items-center gap-2">
            <input
              id={id}
              type="checkbox"
              checked={selected}
              onChange={(event) => onSelect(item.partId, event.target.checked)}
            />
            <Label htmlFor={id}>Apply to {item.sku}</Label>
          </span>
        ) : (
          <span className="font-medium">{item.sku}</span>
        )}{' '}
        {item.name}
      </th>
      <td>
        {item.abc}
        {item.xyz ?? ''}
      </td>
      <td>
        {quantity(demand.mean)} {item.unit}
        {demand.coefficientOfVariation !== null &&
          ` (CV ${demand.coefficientOfVariation.toFixed(2)})`}
      </td>
      {recommended && item.leadTimeDemand ? (
        <>
          <td>
            {quantity(item.leadTimeDemand.mean)} (
            {item.leadTimeDemand.model === 'poisson' ? 'Poisson' : 'normal'})
          </td>
          <td>{change(current.reorderPoint, recommended.reorderPoint)}</td>
          <td>
            {change(current.reorderQuantity, recommended.reorderQuantity)}
          </td>
          <td>
            {percent(current.serviceLevel)} →{' '}
            {percent(recommended.serviceLevel)}
          </td>
          <td>
            {recommended.reorderNeeded
              ? `Reorder ${quantity(recommended.suggestedOrderQuantity)}`
              : 'No order needed'}
          </td>
        </>
      ) : (
        <td colSpan={5}>{item.note}</td>
      )}
    </tr>
  );
}
