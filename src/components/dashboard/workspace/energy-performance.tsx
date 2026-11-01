'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, EnergyPerformance } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CusumChart, EnpiChart } from './energy-charts';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const DAY = 86400000;
const ASSET_LIMIT = 20;
const SAME_ASSETS = '';
const figure = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 4 });
const optional = (value: number | null) =>
  value === null ? 'none' : figure(value);
const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const day = (date: string) =>
  new Date(date + 'T00:00:00.000Z').toLocaleDateString(undefined, {
    timeZone: 'UTC',
  });

/** The API's default periods: four weeks to yesterday (UTC) after eight weeks of baseline. */
function defaultPeriods(now: number) {
  const midnight = Math.floor(now / DAY) * DAY;
  return {
    baselineStart: dateOf(midnight - 84 * DAY),
    baselineEnd: dateOf(midnight - 29 * DAY),
    reportingStart: dateOf(midnight - 28 * DAY),
    reportingEnd: dateOf(midnight - DAY),
  };
}

type Form = ReturnType<typeof defaultPeriods> & {
  meters: string[];
  output: string;
  metric: string;
  measure: string;
  confidence: string;
};

/** The analysis query for the form, or why it cannot be sent. */
function energyQuery(form: Form): URLSearchParams | string {
  if (!form.meters.length) return 'Choose at least one metered asset.';
  if (form.meters.length > ASSET_LIMIT)
    return `Choose at most ${ASSET_LIMIT} metered assets.`;
  if (!form.metric.trim())
    return 'Enter the reading key of the energy counter or power samples.';
  const { baselineStart, baselineEnd, reportingStart, reportingEnd } = form;
  if (
    ![baselineStart, baselineEnd, reportingStart, reportingEnd].every(Boolean)
  )
    return 'Enter the first and last day of both periods.';
  const query = new URLSearchParams({
    assetIds: form.meters.join(','),
    metric: form.metric.trim(),
    measure: form.measure,
    baselineStart,
    baselineEnd,
    reportingStart,
    reportingEnd,
    confidence: form.confidence,
  });
  if (form.output !== SAME_ASSETS) query.set('outputAssetIds', form.output);
  return query;
}

/**
 * Energy performance indicators: energy per good unit, and energy against a baseline
 * model of what the output needed, with the savings and the CUSUM.
 */
export function EnergyPerformanceSection({ assets }: { assets: Asset[] }) {
  const [form, setForm] = useState<Form>(() => ({
    ...defaultPeriods(Date.now()),
    meters: [],
    output: SAME_ASSETS,
    metric: 'energy_kwh',
    measure: 'counter',
    confidence: '0.95',
  }));
  const [report, setReport] = useState<EnergyPerformance | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const edit = (patch: Partial<Form>) => {
    revision.current++;
    setForm((current) => ({ ...current, ...patch }));
    setReport(null);
    setLoading(false);
    setError('');
  };

  const analyse = async (event: FormEvent) => {
    event.preventDefault();
    const query = energyQuery(form);
    if (typeof query === 'string') {
      setError(query);
      return;
    }
    const current = ++revision.current;
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<EnergyPerformance>(
        '/energy/performance?' + query
      );
      if (current === revision.current) setReport(result);
    } catch (cause) {
      if (current === revision.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The energy performance could not be loaded.'
        );
    } finally {
      if (current === revision.current) setLoading(false);
    }
  };
  const date = (
    name: keyof ReturnType<typeof defaultPeriods>,
    text: string
  ) => (
    <div>
      <Label htmlFor={`energy-${name}`}>{text}</Label>
      <Input
        id={`energy-${name}`}
        type="date"
        value={form[name]}
        onChange={(event) => edit({ [name]: event.target.value })}
      />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Energy performance</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Energy performance indicators as ISO 50001 and ISO 50006 describe
          them: energy per good unit by day and week, and energy against a
          baseline model of what the output needed. The model is a straight line
          of daily energy against good units over the baseline period; each
          later day is compared with what it predicts, days outside its
          prediction interval are flagged, and the CUSUM adds up the difference,
          so a steady fall is a steady saving.
        </p>
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={analyse}>
          <div className="sm:row-span-2">
            <Label htmlFor="energy-meters">Energy meters</Label>
            <select
              id="energy-meters"
              multiple
              size={6}
              className={selectClass}
              value={form.meters}
              aria-describedby="energy-meters-hint"
              onChange={(event) =>
                edit({
                  meters: Array.from(
                    event.target.selectedOptions,
                    (option) => option.value
                  ),
                })
              }
            >
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
            <p
              id="energy-meters-hint"
              className="mt-1 text-xs text-muted-foreground"
            >
              Up to {ASSET_LIMIT} assets whose meters are added up; Ctrl or ⌘
              click to choose several.
            </p>
          </div>
          <div>
            <Label htmlFor="energy-output">Output counted on</Label>
            <select
              id="energy-output"
              className={selectClass}
              value={form.output}
              onChange={(event) => edit({ output: event.target.value })}
            >
              <option value={SAME_ASSETS}>The metered assets</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="energy-metric">Energy reading key</Label>
            <Input
              id="energy-metric"
              maxLength={64}
              value={form.metric}
              onChange={(event) => edit({ metric: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="energy-measure">Energy readings are</Label>
            <select
              id="energy-measure"
              className={selectClass}
              value={form.measure}
              onChange={(event) => edit({ measure: event.target.value })}
            >
              <option value="counter">A cumulative counter (kWh)</option>
              <option value="power">Power samples (kW)</option>
            </select>
          </div>
          <div>
            <Label htmlFor="energy-confidence">Prediction interval</Label>
            <select
              id="energy-confidence"
              className={selectClass}
              value={form.confidence}
              onChange={(event) => edit({ confidence: event.target.value })}
            >
              {['0.9', '0.95', '0.99'].map((value) => (
                <option key={value} value={value}>
                  {Number(value) * 100}%
                </option>
              ))}
            </select>
          </div>
          {date('baselineStart', 'Baseline from')}
          {date('baselineEnd', 'Baseline to')}
          {date('reportingStart', 'Reporting from')}
          {date('reportingEnd', 'Reporting to')}
          <Button className="self-end" disabled={loading}>
            {loading ? 'Analysing...' : 'Analyse energy performance'}
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          Days are UTC days; the baseline needs 10 days whose readings cover all
          24 hours on every meter, with output that varies. Choose only the last
          station of a line as its output, so units are not counted at every
          machine. Units follow the readings: kWh from a kWh counter or from
          power in kW.
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && <EnergyResult report={report} />}
      </CardContent>
    </Card>
  );
}

function EnergyResult({ report }: { report: EnergyPerformance }) {
  const { model, baseline, reporting, parameters, data } = report;
  const level = `${parameters.confidence * 100}%`;
  const unmeasured = report.daily.filter((value) => value.energy === null);
  const flagged = report.daily.filter((value) => value.flag);
  const tiles: [string, string][] = [
    ['Baseline energy per good unit', optional(baseline.energyPerUnit)],
    ['Reporting energy per good unit', optional(reporting.energyPerUnit)],
  ];
  if (model && reporting.savings !== null)
    tiles.push(
      [
        'Expected energy per good unit',
        optional(reporting.expectedEnergyPerUnit),
      ],
      [
        reporting.savings >= 0 ? 'Energy saved' : 'Energy used beyond expected',
        `${figure(Math.abs(reporting.savings))}${reporting.savingsPercent === null ? '' : ` (${figure(Math.abs(reporting.savingsPercent))}%)`}`,
      ],
      [
        `Savings ${level} interval`,
        `${figure(reporting.savingsLower!)} to ${figure(reporting.savingsUpper!)}`,
      ],
      ['Baseline model R²', model.rSquared.toFixed(2)]
    );
  return (
    <div className="space-y-4">
      <p className="text-sm">{report.interpretation}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded border p-3">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="text-xl font-semibold">{value}</p>
          </div>
        ))}
      </div>
      {model && (
        <p className="text-xs text-muted-foreground">
          Baseline model over {plural(model.days, 'day')}: energy a day ={' '}
          {figure(model.intercept.estimate)} (standard error{' '}
          {figure(model.intercept.standardError)}) +{' '}
          {figure(model.slope.estimate)} (standard error{' '}
          {figure(model.slope.standardError)}) × good units; slope p-value{' '}
          {model.slope.pValue === null ? 'none' : figure(model.slope.pValue)},
          residual standard error {figure(model.residualStandardError)} a day,
          fitted for {figure(model.production.minimum)}-
          {figure(model.production.maximum)} good units a day.
        </p>
      )}
      <EnpiChart days={report.daily} />
      <p className="text-xs text-muted-foreground">
        Dots are each day&apos;s energy per good unit
        {model &&
          ', dashes what the baseline model expects for its output; larger dots lie outside the prediction interval, red above and green below'}
        . The dashed rule marks the start of the reporting period.
      </p>
      {model && (
        <>
          <CusumChart days={report.daily} />
          <p className="text-xs text-muted-foreground">
            The CUSUM adds up actual less expected energy day by day. It ends
            the baseline at 0; a steady fall after that is a steady saving, and
            a change of slope dates a change in performance.
          </p>
        </>
      )}
      <ul className="space-y-1 text-xs text-muted-foreground">
        {data.assets.map((asset) => (
          <li key={asset.assetId}>
            {asset.name}: {plural(asset.readings, 'reading')} of{' '}
            {parameters.metric}
            {asset.resets ? `, ${plural(asset.resets, 'counter reset')}` : ''}
            {asset.gaps
              ? `, ${plural(asset.gaps, 'gap')} over ${data.maximumGapHours} hours`
              : ''}
            .
          </li>
        ))}
        <li>
          Output:{' '}
          {plural(
            data.output.reduce((sum, asset) => sum + asset.runs, 0),
            'production run'
          )}{' '}
          on {data.output.map((asset) => asset.name).join(', ')}.
        </li>
        {unmeasured.length > 0 && (
          <li>
            Days left out for lacking readings in part of the day:{' '}
            {unmeasured.length} of {report.daily.length}.
          </li>
        )}
      </ul>
      {flagged.length > 0 && (
        <table className="w-full text-left text-sm">
          <caption className="py-2 text-left">
            Days outside the {level} prediction interval
          </caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Period</th>
              <th scope="col">Good units</th>
              <th scope="col">Energy</th>
              <th scope="col">Expected</th>
              <th scope="col">Interval</th>
            </tr>
          </thead>
          <tbody>
            {flagged.map((value) => (
              <tr key={value.date} className="border-t">
                <th scope="row" className="py-1 font-normal">
                  {day(value.date)}
                </th>
                <td>{value.period}</td>
                <td>{figure(value.goodUnits)}</td>
                <td>
                  {figure(value.energy!)}{' '}
                  {value.flag === 'above' ? '(above)' : '(below)'}
                </td>
                <td>{figure(value.expected!)}</td>
                <td>
                  {figure(value.lower!)}-{figure(value.upper!)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <table className="w-full text-left text-sm">
        <caption className="py-2 text-left">
          Energy per good unit by ISO week (measured days only)
        </caption>
        <thead>
          <tr>
            <th scope="col">Week of</th>
            <th scope="col">Period</th>
            <th scope="col">Days</th>
            <th scope="col">Energy</th>
            <th scope="col">Good units</th>
            <th scope="col">Per unit</th>
            <th scope="col">Expected</th>
          </tr>
        </thead>
        <tbody>
          {report.weekly.map((week) => (
            <tr key={week.period + week.start} className="border-t">
              <th scope="row" className="py-1 font-normal">
                {day(week.start)}
              </th>
              <td>{week.period}</td>
              <td>{week.days}</td>
              <td>{figure(week.energy)}</td>
              <td>{figure(week.goodUnits)}</td>
              <td>{optional(week.energyPerUnit)}</td>
              <td>{optional(week.expected)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
