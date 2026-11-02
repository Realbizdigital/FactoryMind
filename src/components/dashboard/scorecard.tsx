'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import {
  metricGroups,
  recentPeriods,
  type MetricStatus,
  type MetricUnit,
  type ScorecardPeriod,
  type TargetBand,
} from '@/lib/scorecard';
import type {
  MaintenanceScorecard,
  ScorecardMetric,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
/** How far back the period choice reaches: a year of months or two of quarters. */
const CHOICES: Record<ScorecardPeriod, number> = { month: 12, quarter: 8 };
const statusLabels: Record<MetricStatus, string> = {
  'on-target': 'On target',
  watch: 'Watch',
  'off-target': 'Off target',
  'no-data': 'No data',
};
const statusStyles: Record<MetricStatus, string> = {
  'on-target': 'border-green-700 text-green-800',
  watch: 'border-amber-600 text-amber-800',
  'off-target': 'border-destructive bg-destructive text-destructive-foreground',
  'no-data': 'border-muted-foreground text-muted-foreground',
};
const typeLabels: Record<string, string> = {
  corrective: 'Corrective',
  preventive: 'Preventive',
  inspection: 'Inspection',
  unclassified: 'Unclassified',
};

const plain = (value: number, digits = 1) =>
  value.toLocaleString(undefined, { maximumFractionDigits: digits });
function formatValue(value: number | null, unit: MetricUnit) {
  if (value === null) return 'No data';
  switch (unit) {
    case 'percent':
      return `${plain(value)}%`;
    case 'hours':
      return `${plain(value)} h`;
    case 'days':
      return `${plain(value)} days`;
    case 'weeks':
      return `${plain(value)} weeks`;
    case 'turns':
      return `${plain(value)} a year`;
    case 'money':
    case 'count':
      return plain(value, 2);
  }
}

/** The good range of a target band in words. */
function targetText(target: TargetBand, unit: MetricUnit) {
  const { min, max } = target.good;
  if (target.measure === 'targets')
    return `${formatValue(min, 'percent')} within their service-level target or more`;
  if (target.measure === 'change') {
    if (target.better === 'lower')
      return `No more than ${max}% above the previous period`;
    if (target.better === 'higher')
      return `No more than ${-min!}% below the previous period`;
    return `Within ${max}% of the previous period`;
  }
  if (target.better === 'higher') return `${formatValue(min, unit)} or more`;
  if (target.better === 'lower') return `${formatValue(max, unit)} or less`;
  return `${formatValue(min, unit)} to ${formatValue(max, unit)}`;
}

function trendText(metric: ScorecardMetric) {
  if (metric.trend === null) return 'No comparison';
  if (metric.trend === 'flat') return 'Flat';
  const size =
    metric.unit === 'percent'
      ? `${plain(Math.abs(metric.change!))} points`
      : formatValue(Math.abs(metric.change!), metric.unit);
  const verdict =
    metric.improving === null ? '' : metric.improving ? ', better' : ', worse';
  return `${metric.trend === 'up' ? 'Up' : 'Down'} ${size}${verdict}`;
}

/** One metric: its figures in a row, then what it means and rests on below them. */
function MetricRows({ metric }: { metric: ScorecardMetric }) {
  return (
    <>
      <tr className="border-t align-top">
        <th scope="row" className="pt-3 pr-4 text-left font-medium">
          {metric.name}
        </th>
        <td className="pt-3 pr-4 font-medium">
          {formatValue(metric.value, metric.unit)}
        </td>
        <td className="pt-3 pr-4">
          {formatValue(metric.previous, metric.unit)}
        </td>
        <td className="pt-3 pr-4">{trendText(metric)}</td>
        <td className="pt-3 pr-4">{targetText(metric.target, metric.unit)}</td>
        <td className="pt-3">
          <span
            className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${statusStyles[metric.status]}`}
          >
            {statusLabels[metric.status]}
          </span>
        </td>
      </tr>
      <tr>
        <td colSpan={6} className="pb-3 text-xs text-muted-foreground">
          <p>
            {metric.definition}
            {metric.reference && ` Follows ${metric.reference}.`} Target:{' '}
            {metric.target.basis}
          </p>
          {metric.facts.length > 0 && (
            <p>
              {metric.facts
                .map(
                  (fact) =>
                    `${fact.label}: ${formatValue(fact.current, fact.unit)} (previous ${formatValue(fact.previous, fact.unit)})`
                )
                .join('; ')}
              .
            </p>
          )}
          {metric.note && <p className="text-foreground">{metric.note}</p>}
        </td>
      </tr>
    </>
  );
}

function CostTable({
  caption,
  heading,
  rows,
  card,
}: {
  caption: string;
  heading: string;
  rows: { key: string; name: string; current: number; previous: number }[];
  card: MaintenanceScorecard;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="py-2 text-left font-medium">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col">{card.current.label}</th>
            <th scope="col">{card.previous.label}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t">
              <th scope="row" className="py-2 font-normal">
                {row.name}
              </th>
              <td>{formatValue(row.current, 'money')}</td>
              <td>{formatValue(row.previous, 'money')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScorecardView({ card }: { card: MaintenanceScorecard }) {
  const { current, previous, summary, costs } = card;
  return (
    <div className="space-y-6">
      <p role="status">
        {current.partial
          ? `${current.label} to date, compared with the same days of ${previous.label}.`
          : `${current.label} compared with ${previous.label}.`}{' '}
        {summary.onTarget} on target, {summary.watch} to watch,{' '}
        {summary.offTarget} off target and {summary.noData} without data.
      </p>
      {metricGroups.map((group) => (
        <Card key={group.key} className="print:break-inside-avoid">
          <CardHeader>
            <CardTitle>{group.name}</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                {group.name} for {current.label}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col">{current.label}</th>
                  <th scope="col">{previous.label}</th>
                  <th scope="col">Trend</th>
                  <th scope="col">Target</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {card.metrics
                  .filter((metric) => metric.group === group.key)
                  .map((metric) => (
                    <MetricRows key={metric.key} metric={metric} />
                  ))}
              </tbody>
            </table>
            {group.key === 'cost' && costs.assets > 0 && (
              <div className="mt-4 grid gap-6 lg:grid-cols-2">
                <CostTable
                  caption="Cost by maintenance type"
                  heading="Type"
                  card={card}
                  rows={costs.byType.map((item) => ({
                    key: item.maintenanceType,
                    name:
                      typeLabels[item.maintenanceType] ?? item.maintenanceType,
                    current: item.current,
                    previous: item.previous,
                  }))}
                />
                <div>
                  <CostTable
                    caption="Cost by asset, highest first"
                    heading="Asset"
                    card={card}
                    rows={costs.byAsset.map((item) => ({
                      key: item.assetId ?? 'none',
                      name: item.name,
                      current: item.current,
                      previous: item.previous,
                    }))}
                  />
                  {costs.assets > costs.byAsset.length && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {costs.assets - costs.byAsset.length} more with smaller
                      costs are not listed.
                    </p>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ))}
      <p className="text-xs text-muted-foreground">
        Periods are UTC calendar months and quarters. Target bands are reference
        points from common practice, not pass or fail limits: set your own where
        your plant differs. Generated{' '}
        {new Date(card.generatedAt).toLocaleString()}.
      </p>
    </div>
  );
}

/** The maintenance KPI scorecard of the active workspace, for a month or quarter. */
export function Scorecard() {
  const [now] = useState(() => Date.now());
  const [kind, setKind] = useState<ScorecardPeriod>('month');
  const choices = useMemo(
    () => recentPeriods(kind, now, CHOICES[kind]),
    [kind, now]
  );
  const [start, setStart] = useState(choices[0].start);
  const [card, setCard] = useState<MaintenanceScorecard | null>(null);
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const revision = useRef(0);
  const choose = (next: ScorecardPeriod, at: string) => {
    setKind(next);
    setStart(at);
    setCard(null);
    setError('');
  };
  useEffect(() => {
    const current = ++revision.current;
    apiRequest<MaintenanceScorecard>(
      `/reports/scorecard?${new URLSearchParams({ period: kind, at: start })}`
    )
      .then((result) => {
        if (current === revision.current) setCard(result);
      })
      .catch((cause) => {
        if (current !== revision.current) return;
        if (cause instanceof BackendRequestError && cause.status === 401)
          setSignedOut(true);
        setError(
          cause instanceof Error
            ? cause.message
            : 'The scorecard could not be loaded.'
        );
      });
  }, [kind, start]);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Maintenance scorecard</h1>
        <p className="text-muted-foreground">
          The standard maintenance KPIs for a month or quarter against the one
          before, following SMRP definitions where they exist and worked out
          from the workspace&apos;s own records.
        </p>
      </div>
      {signedOut ? (
        <Link href="/dashboard/account" className="underline">
          Sign in to see your maintenance scorecard
        </Link>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3 print:hidden">
          <div>
            <Label htmlFor="scorecard-length">Period length</Label>
            <select
              id="scorecard-length"
              className={selectClass}
              value={kind}
              onChange={(event) => {
                const next = event.target.value as ScorecardPeriod;
                choose(next, recentPeriods(next, now, 1)[0].start);
              }}
            >
              <option value="month">Month</option>
              <option value="quarter">Quarter</option>
            </select>
          </div>
          <div>
            <Label htmlFor="scorecard-period">Reporting period</Label>
            <select
              id="scorecard-period"
              className={selectClass}
              value={start}
              onChange={(event) => choose(kind, event.target.value)}
            >
              {choices.map((choice) => (
                <option key={choice.start} value={choice.start}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="button"
            variant="outline"
            className="self-end"
            disabled={!card}
            onClick={() => window.print()}
          >
            Print scorecard
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {card && <ScorecardView card={card} />}
    </div>
  );
}
