'use client';
import type { PartOptimisation, StockOptimisation } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';

export const PAGE = 100;

export const quantity = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 3 });
const money = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const percent = (value: number | null) =>
  value === null ? 'off' : `${(value * 100).toFixed(1)}%`;
export const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
export const change = (from: number, to: number | null) =>
  to === null || to === from
    ? quantity(from)
    : `${quantity(from)} → ${quantity(to)}`;

export function OptimisationResult({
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
