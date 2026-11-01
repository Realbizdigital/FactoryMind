'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '@/lib/api-client';
import type {
  Asset,
  FailureCode,
  ReplacementAdvice as Advice,
  WeibullReport,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { WeibullPlot } from './weibull-plot';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const YEAR = 365.25 * 86400000;
/** The longest interval a maintenance schedule accepts. */
const SCHEDULE_MAXIMUM_DAYS = 3650;
const patterns = {
  'infant-mortality': 'Infant mortality',
  random: 'Random',
  'wear-out': 'Wear-out',
} as const;
const methods = {
  'median-rank-regression': 'Median-rank regression',
  'maximum-likelihood': 'Maximum likelihood',
} as const;
const figure = (value: number, digits = 3) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: digits });
const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

/** Separate the asset or equipment type encoded in a scope option value. */
function parseScope(value: string) {
  const split = value.indexOf(':');
  return {
    kind: value.slice(0, split) as 'asset' | 'type',
    value: value.slice(split + 1),
  };
}

/** Weibull fit of failure lives, the pattern it reveals and the cheapest replacement age. */
export function WeibullSection({
  assets,
  failureCodes,
  busy,
  perform,
}: {
  assets: Asset[];
  failureCodes: FailureCode[];
  busy: boolean;
  perform: Perform;
}) {
  const [scope, setScope] = useState('');
  const [problemCode, setProblemCode] = useState('');
  const [years, setYears] = useState('3');
  const [preventiveCost, setPreventiveCost] = useState('');
  const [correctiveCost, setCorrectiveCost] = useState('');
  const [report, setReport] = useState<WeibullReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    []
  );
  const edit = (set: (value: string) => void) => (value: string) => {
    revision.current++;
    set(value);
    setReport(null);
    setLoading(false);
    setError('');
  };
  const types = [...new Set(assets.map((asset) => asset.equipmentType))].sort();
  const problems = failureCodes.filter((code) => code.kind === 'problem');

  const analyse = async (event: FormEvent) => {
    event.preventDefault();
    if (!preventiveCost !== !correctiveCost) {
      setError(
        'Enter both costs to recommend a replacement interval, or leave both empty.'
      );
      return;
    }
    const current = ++revision.current;
    setLoading(true);
    setError('');
    setReport(null);
    const chosen = parseScope(scope);
    const until = new Date();
    const params = new URLSearchParams({
      [chosen.kind === 'asset' ? 'assetId' : 'equipmentType']: chosen.value,
      since: new Date(until.getTime() - Number(years) * YEAR).toISOString(),
      until: until.toISOString(),
    });
    if (problemCode) params.set('problemCode', problemCode);
    if (preventiveCost) {
      params.set('preventiveCost', preventiveCost);
      params.set('correctiveCost', correctiveCost);
    }
    try {
      const result = await apiRequest<WeibullReport>(
        '/reliability/weibull?' + params
      );
      if (current === revision.current) setReport(result);
    } catch (cause) {
      if (current === revision.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The life analysis could not be loaded.'
        );
    } finally {
      if (current === revision.current) setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Weibull life analysis</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Fits a Weibull distribution to the lives between completed failures
          and preventive replacements, to tell wear-out (time-based replacement
          pays off) from random failures and infant mortality (it does not).
          With both costs, it finds the replacement age with the lowest cost per
          hour in service.
        </p>
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={analyse}>
          <div>
            <Label htmlFor="weibull-scope">Weibull scope</Label>
            <select
              id="weibull-scope"
              className={selectClass}
              value={scope}
              onChange={(event) => edit(setScope)(event.target.value)}
            >
              <option value="">Choose an asset or equipment type</option>
              <optgroup label="Assets">
                {assets.map((asset) => (
                  <option key={asset.id} value={'asset:' + asset.id}>
                    {asset.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Equipment types (assets pooled)">
                {types.map((type) => (
                  <option key={type} value={'type:' + type}>
                    {type}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div>
            <Label htmlFor="weibull-mode">Weibull failure mode</Label>
            <select
              id="weibull-mode"
              className={selectClass}
              value={problemCode}
              onChange={(event) => edit(setProblemCode)(event.target.value)}
            >
              <option value="">All failures</option>
              {problems.map((code) => (
                <option key={code.code} value={code.code}>
                  {code.code} - {code.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="weibull-window">Weibull window</Label>
            <select
              id="weibull-window"
              className={selectClass}
              value={years}
              onChange={(event) => edit(setYears)(event.target.value)}
            >
              {['1', '2', '3', '5', '10'].map((value) => (
                <option key={value} value={value}>
                  Last {value} year{value === '1' ? '' : 's'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="weibull-preventive">
              Planned replacement cost (optional)
            </Label>
            <Input
              id="weibull-preventive"
              type="number"
              min="0.01"
              step="any"
              value={preventiveCost}
              onChange={(event) => edit(setPreventiveCost)(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="weibull-corrective">
              Cost of a failure (optional)
            </Label>
            <Input
              id="weibull-corrective"
              type="number"
              min="0.01"
              step="any"
              value={correctiveCost}
              onChange={(event) => edit(setCorrectiveCost)(event.target.value)}
            />
          </div>
          <Button className="self-end" disabled={loading || !scope}>
            {loading ? 'Analysing...' : 'Analyse life data'}
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          A failure is a completed corrective order or one with a problem code;
          with a failure mode chosen, other failures count as suspensions. The
          failure cost should include repair, lost output and secondary damage.
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && (
          <WeibullResult
            report={report}
            scope={parseScope(scope)}
            assets={assets}
            busy={busy}
            perform={perform}
          />
        )}
      </CardContent>
    </Card>
  );
}

function WeibullResult({
  report,
  scope,
  assets,
  busy,
  perform,
}: {
  report: WeibullReport;
  scope: ReturnType<typeof parseScope>;
  assets: Asset[];
  busy: boolean;
  perform: Perform;
}) {
  const { data, headline, regression, likelihood, derived } = report;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {plural(data.failures, 'failure')} and{' '}
        {plural(data.suspensions, 'suspension')} from{' '}
        {plural(data.ordersRead, 'completed order')} on{' '}
        {plural(report.scope.assets, 'asset')}.
        {data.excluded > 0 &&
          ` ${plural(data.excluded, 'order')} overlapped unfinished work or began before the window and add no life.`}
      </p>
      {data.truncated && (
        <p className="text-xs text-muted-foreground">
          Only the newest 20,000 orders were read, so lives are traced from{' '}
          {new Date(report.window.since).toLocaleDateString()}.
        </p>
      )}
      {headline && regression && derived && report.pattern && (
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            ['Shape β', figure(headline.beta)],
            ['Scale η', figure(headline.eta) + ' h'],
            ['Probability plot R²', regression.rSquared.toFixed(3)],
            ['Mean time to failure', figure(derived.mttfHours) + ' h'],
            ['B10 life (10% failed)', figure(derived.b10Hours) + ' h'],
            ['Failure pattern', patterns[report.pattern]],
          ].map(([label, value]) => (
            <div key={label} className="rounded border p-3">
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="text-xl font-semibold">{value}</p>
            </div>
          ))}
        </div>
      )}
      <p className="text-sm">{report.interpretation}</p>
      {headline && regression && derived && (
        <>
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left">
              Both estimates; the headline is {methods[headline.method]}
            </caption>
            <thead>
              <tr>
                <th scope="col">Method</th>
                <th scope="col">β</th>
                <th scope="col">η (h)</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t">
                <th scope="row" className="py-1 font-normal">
                  Median-rank regression
                </th>
                <td>{figure(regression.beta)}</td>
                <td>{figure(regression.eta)}</td>
              </tr>
              <tr className="border-t">
                <th scope="row" className="py-1 font-normal">
                  Maximum likelihood
                </th>
                {likelihood ? (
                  <>
                    <td>{figure(likelihood.beta)}</td>
                    <td>{figure(likelihood.eta)}</td>
                  </>
                ) : (
                  <td colSpan={2}>No estimate for these lives</td>
                )}
              </tr>
            </tbody>
          </table>
          <p className="text-sm">
            Chance of running without failure from new:{' '}
            {derived.survival
              .map((row) => `${figure(row.hours, 6)} h ${row.percent}%`)
              .join(', ')}
            .
          </p>
          <WeibullPlot points={report.plot.points} headline={headline} />
          {report.plot.truncated && (
            <p className="text-xs text-muted-foreground">
              The plot shows 200 failures spread over the range.
            </p>
          )}
        </>
      )}
      {report.interval && (
        <ReplacementAdvice
          report={report}
          interval={report.interval}
          asset={
            scope.kind === 'asset'
              ? assets.find((item) => item.id === scope.value)
              : undefined
          }
          busy={busy}
          perform={perform}
        />
      )}
    </div>
  );
}

function ReplacementAdvice({
  report,
  interval,
  asset,
  busy,
  perform,
}: {
  report: WeibullReport;
  interval: Advice;
  asset: Asset | undefined;
  busy: boolean;
  perform: Perform;
}) {
  if (!interval.recommended)
    return <p className="text-sm">{interval.reason}</p>;
  const days = Math.round(interval.days);
  const create = () =>
    perform(
      () =>
        apiRequest('/maintenance-schedules', {
          method: 'POST',
          body: JSON.stringify({
            assetId: asset!.id,
            title: `Age-based replacement${report.scope.problemCode ? ` (${report.scope.problemCode})` : ''}`,
            description: `From Weibull analysis: β ${figure(report.headline!.beta)}, η ${figure(report.headline!.eta)} h over ${plural(report.data.failures, 'failure')}. Replacing every ${figure(interval.hours, 4)} hours saves about ${interval.savingPercent}% of the cost of running to failure.`,
            maintenanceType: 'preventive',
            intervalDays: days,
            firstDueAt: new Date(Date.now() + days * 86400000).toISOString(),
          }),
        }),
      `Preventive schedule created for ${asset!.name}: replace every ${days} day${days === 1 ? '' : 's'}.`
    );
  return (
    <div className="space-y-2 rounded border p-3">
      <p className="text-sm">
        Replace every <strong>{figure(interval.hours, 4)} hours</strong> (
        {figure(interval.days, 3)} days) in service: about{' '}
        {figure(interval.costRate)} per hour against{' '}
        {figure(interval.runToFailureCostRate)} per hour when running to
        failure, a saving of {interval.savingPercent}%.
      </p>
      {!asset ? (
        <p className="text-xs text-muted-foreground">
          The interval applies to each pooled asset; analyse one asset to
          schedule it.
        </p>
      ) : interval.days < 1 ? (
        <p className="text-xs text-muted-foreground">
          Schedules repeat in whole days, so an interval under a day cannot be
          scheduled.
        </p>
      ) : days > SCHEDULE_MAXIMUM_DAYS ? (
        <p className="text-xs text-muted-foreground">
          Schedules repeat at most every {SCHEDULE_MAXIMUM_DAYS} days, so this
          interval cannot be scheduled.
        </p>
      ) : (
        <Button variant="outline" disabled={busy} onClick={create}>
          Create a schedule every {days} day{days === 1 ? '' : 's'}
        </Button>
      )}
    </div>
  );
}
