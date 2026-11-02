'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, FailureCode, GrowthReport } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { GrowthPlot } from './growth-plot';

const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const YEAR = 365.25 * 86400000;
const WHOLE_WORKSPACE = 'all';
const trends = {
  improving: 'Improving',
  steady: 'Steady',
  deteriorating: 'Deteriorating',
} as const;
const figure = (value: number, digits = 3) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: digits });
const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const range = (low: number, high: number) => `${figure(low)}-${figure(high)}`;

/** The query for a scope option: an asset, an equipment type or the whole workspace. */
function scopeParams(value: string): Record<string, string> {
  if (value === WHOLE_WORKSPACE) return {};
  const split = value.indexOf(':');
  return {
    [value.slice(0, split) === 'asset' ? 'assetId' : 'equipmentType']:
      value.slice(split + 1),
  };
}

/** Crow-AMSAA reliability growth: whether failures are becoming rarer over time. */
export function ReliabilityGrowthSection({
  assets,
  failureCodes,
}: {
  assets: Asset[];
  failureCodes: FailureCode[];
}) {
  const [scope, setScope] = useState(WHOLE_WORKSPACE);
  const [problemCode, setProblemCode] = useState('');
  const [years, setYears] = useState('10');
  const [confidence, setConfidence] = useState('0.9');
  const [horizonDays, setHorizonDays] = useState('30');
  const [report, setReport] = useState<GrowthReport | null>(null);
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
    const horizon = Number(horizonDays);
    if (!Number.isInteger(horizon) || horizon < 1 || horizon > 366) {
      setError('Enter a projection horizon of 1 to 366 whole days.');
      return;
    }
    const current = ++revision.current;
    setLoading(true);
    setError('');
    setReport(null);
    const until = new Date();
    const params = new URLSearchParams({
      ...scopeParams(scope),
      since: new Date(until.getTime() - Number(years) * YEAR).toISOString(),
      until: until.toISOString(),
      confidence,
      horizonDays: String(horizon),
    });
    if (problemCode) params.set('problemCode', problemCode);
    try {
      const result = await apiRequest<GrowthReport>(
        '/reliability/growth?' + params
      );
      if (current === revision.current) setReport(result);
    } catch (cause) {
      if (current === revision.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The reliability growth analysis could not be loaded.'
        );
    } finally {
      if (current === revision.current) setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Reliability growth</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Fits the Crow-AMSAA model to cumulative failures over cumulative
          operating hours, to tell whether failures are becoming rarer
          (reliability growth), arriving at a steady rate or becoming more
          frequent, what the failure rate is now and how many failures to expect
          next. It also finds a change point, such as a redesign, when the
          history splits markedly better in two.
        </p>
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={analyse}>
          <div>
            <Label htmlFor="growth-scope">Growth scope</Label>
            <select
              id="growth-scope"
              className={selectClass}
              value={scope}
              onChange={(event) => edit(setScope)(event.target.value)}
            >
              <option value={WHOLE_WORKSPACE}>Whole workspace</option>
              <optgroup label="Equipment types (assets pooled)">
                {types.map((type) => (
                  <option key={type} value={'type:' + type}>
                    {type}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Assets">
                {assets.map((asset) => (
                  <option key={asset.id} value={'asset:' + asset.id}>
                    {asset.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div>
            <Label htmlFor="growth-mode">Growth failure mode</Label>
            <select
              id="growth-mode"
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
            <Label htmlFor="growth-window">Growth window</Label>
            <select
              id="growth-window"
              className={selectClass}
              value={years}
              onChange={(event) => edit(setYears)(event.target.value)}
            >
              <option value="10">Whole history (up to 10 years)</option>
              {['5', '3', '2', '1'].map((value) => (
                <option key={value} value={value}>
                  Last {value} year{value === '1' ? '' : 's'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="growth-confidence">Growth confidence</Label>
            <select
              id="growth-confidence"
              className={selectClass}
              value={confidence}
              onChange={(event) => edit(setConfidence)(event.target.value)}
            >
              {['0.8', '0.9', '0.95', '0.99'].map((value) => (
                <option key={value} value={value}>
                  {Number(value) * 100}%
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="growth-horizon">Projection horizon (days)</Label>
            <Input
              id="growth-horizon"
              type="number"
              min="1"
              max="366"
              step="1"
              value={horizonDays}
              onChange={(event) => edit(setHorizonDays)(event.target.value)}
            />
          </div>
          <Button className="self-end" disabled={loading}>
            {loading ? 'Analysing...' : 'Analyse reliability growth'}
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">
          Failures and service are traced as in the Weibull analysis. Pooled
          assets share one clock: their operating hours are added up, so an
          asset joining the fleet adds hours as well as failures. Time starts
          with the window, so the whole history gives the truest trend.
        </p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {report && <GrowthResult report={report} />}
      </CardContent>
    </Card>
  );
}

function GrowthResult({ report }: { report: GrowthReport }) {
  const { data, fit, goodnessOfFit, current, projection, changePoint } = report;
  const level = `${report.confidence * 100}%`;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {plural(data.failures, 'failure')} over {figure(data.operatingHours, 6)}{' '}
        operating hours on {plural(report.scope.assets, 'asset')}, from{' '}
        {plural(data.ordersRead, 'completed order')}.
        {data.excluded > 0 &&
          ` ${plural(data.excluded, 'order')} overlapped unfinished work or began before the window and add no operating time.`}
      </p>
      {data.truncated && (
        <p className="text-xs text-muted-foreground">
          Only the newest 20,000 orders were read, so the history starts on{' '}
          {new Date(report.window.since).toLocaleDateString()}.
        </p>
      )}
      {fit && goodnessOfFit && current && projection && (
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            ['Growth shape β', figure(fit.beta)],
            [`β ${level} interval`, range(fit.betaLower, fit.betaUpper)],
            ['Reliability trend', trends[fit.trend]],
            ['Instantaneous MTBF', figure(current.mtbfHours) + ' h'],
            ['Cumulative MTBF', figure(current.cumulativeMtbfHours) + ' h'],
            [
              `Failures expected in ${plural(projection.days, 'day')}`,
              figure(projection.expectedFailures),
            ],
          ].map(([label, value]) => (
            <div key={label} className="rounded border p-3">
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="text-xl font-semibold">{value}</p>
            </div>
          ))}
        </div>
      )}
      <p className="text-sm">{report.interpretation}</p>
      {fit && goodnessOfFit && (
        <>
          <p className="text-xs text-muted-foreground">
            Cramér-von Mises goodness of fit: {figure(goodnessOfFit.statistic)}{' '}
            against {goodnessOfFit.criticalValue.toFixed(3)} at{' '}
            {goodnessOfFit.significance * 100}% significance;{' '}
            {goodnessOfFit.rejected
              ? 'a single power law is rejected.'
              : 'a single power law fits.'}
          </p>
          {changePoint && (
            <table className="w-full text-left text-sm">
              <caption className="py-2 text-left">
                Change point at {figure(changePoint.operatingHours, 6)}{' '}
                operating hours, after the failure of{' '}
                {new Date(changePoint.at).toLocaleDateString()}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Stretch</th>
                  <th scope="col">Failures</th>
                  <th scope="col">β</th>
                  <th scope="col">{level} interval</th>
                  <th scope="col">Trend</th>
                </tr>
              </thead>
              <tbody>
                {changePoint.segments.map((segment, index) => (
                  <tr key={index} className="border-t">
                    <th scope="row" className="py-1 font-normal">
                      {index ? 'After' : 'Before'} (
                      {figure(segment.fromHours, 6)}-
                      {figure(segment.toHours, 6)} h)
                    </th>
                    <td>{segment.failures}</td>
                    <td>{figure(segment.beta)}</td>
                    <td>{range(segment.betaLower, segment.betaUpper)}</td>
                    <td>{trends[segment.trend]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <GrowthPlot
            points={report.plot.points}
            curves={report.plot.curves}
            beta={fit.beta}
          />
          <p className="text-xs text-muted-foreground">
            On these axes the model is a straight line whose slope is β: below
            1, failures are becoming rarer.
            {changePoint &&
              ' Dashed lines are the two segments either side of the change point.'}
            {report.plot.truncated &&
              ' The plot shows 200 failures spread over the range.'}
          </p>
        </>
      )}
    </div>
  );
}
