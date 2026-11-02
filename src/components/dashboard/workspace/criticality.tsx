'use client';
import { apiRequest } from '@/lib/api-client';
import {
  classPriority,
  consequenceAreas,
  type ConsequenceArea,
  type RiskClass,
} from '@/lib/criticality';
import type {
  Asset,
  CriticalityReport,
  CriticalityReportAsset,
  WorkRequest,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const SCALE = [1, 2, 3, 4, 5];

const areaLabels: Record<ConsequenceArea | 'likelihood', string> = {
  safety: 'Safety consequence',
  environment: 'Environmental consequence',
  production: 'Production consequence',
  cost: 'Cost consequence',
  likelihood: 'Likelihood of failure',
};
const consequenceWords = [
  'negligible',
  'minor',
  'moderate',
  'major',
  'catastrophic',
];
const likelihoodWords = [
  'rare',
  'unlikely',
  'possible',
  'likely',
  'almost certain',
];
const classRanges: Record<RiskClass, string> = {
  A: 'risk 15 and above',
  B: 'risk 8 to 14',
  C: 'risk below 8',
};
/** Class styles add weight and a border, so the class never rests on colour alone. */
const classStyles: Record<RiskClass, string> = {
  A: 'border-destructive bg-destructive/10 font-semibold text-destructive',
  B: 'border-foreground font-semibold',
  C: 'text-muted-foreground',
};

export function ClassBadge({ riskClass }: { riskClass: RiskClass | null }) {
  if (!riskClass) return null;
  return (
    <span
      className={`rounded border px-2 py-0.5 text-xs ${classStyles[riskClass]}`}
    >
      Class {riskClass}
    </span>
  );
}

const urgency = ['low', 'medium', 'high', 'critical'];
/**
 * The priority the server gives an accepted request when the triager keeps the
 * suggestion: the more urgent of what the urgency suggests and what the asset's class sets.
 */
export function suggestedPriority(request: WorkRequest, assets: Asset[]) {
  const fromUrgency = { low: 'low', normal: 'medium', urgent: 'high' }[
    request.urgency
  ];
  const critical = assets.find((asset) => asset.id === request.assetId)
    ?.criticality?.defaultPriority;
  return critical && urgency.indexOf(critical) > urgency.indexOf(fromUrgency)
    ? critical
    : fromUrgency;
}

/** One asset's criticality, with an assessment form for planners. */
export function CriticalityPanel({
  asset,
  canManage,
  busy,
  perform,
}: {
  asset: Asset;
  canManage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const current = asset.criticality;
  const prefix = 'criticality-' + asset.id;
  return (
    <details className="mt-2 rounded border p-2 text-sm">
      <summary className="cursor-pointer">
        Criticality of {asset.name}:{' '}
        {current
          ? `class ${current.riskClass}, risk ${current.riskScore} of 25`
          : 'not assessed'}
      </summary>
      <div className="mt-3 space-y-3">
        {current ? (
          <div className="space-y-1">
            <p>
              Worst consequence {current.consequence} (
              {consequenceWords[current.consequence - 1]}) × likelihood{' '}
              {current.likelihood} ({likelihoodWords[current.likelihood - 1]}) =
              risk {current.riskScore}. New work on {asset.name} defaults to{' '}
              {current.defaultPriority} priority.
            </p>
            <p className="text-muted-foreground">
              Safety {current.safety}, environment {current.environment},
              production {current.production}, cost {current.cost}. Assessed by{' '}
              {current.assessedByName} on{' '}
              <time dateTime={current.assessedAt}>
                {new Date(current.assessedAt).toLocaleString()}
              </time>
              .
            </p>
            {current.note && <p className="break-words">{current.note}</p>}
          </div>
        ) : (
          <p>
            Not assessed: new work on {asset.name} defaults to medium priority.
          </p>
        )}
        {canManage && (
          <form
            className="grid gap-2 sm:grid-cols-3"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const score = (name: string) => Number(data.get(name));
              void perform(
                () =>
                  apiRequest(`/assets/${asset.id}/criticality`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      safety: score('safety'),
                      environment: score('environment'),
                      production: score('production'),
                      cost: score('cost'),
                      likelihood: score('likelihood'),
                      note: data.get('note'),
                      version: current?.version ?? 0,
                    }),
                  }),
                (result) => {
                  const assessed = result as NonNullable<Asset['criticality']>;
                  return `${asset.name} assessed as class ${assessed.riskClass} (risk ${assessed.riskScore}).`;
                }
              );
            }}
          >
            {([...consequenceAreas, 'likelihood'] as const).map((area) => (
              <div key={area}>
                <Label htmlFor={`${prefix}-${area}`}>
                  {areaLabels[area]} for {asset.name}
                </Label>
                <select
                  id={`${prefix}-${area}`}
                  name={area}
                  className={selectClass}
                  defaultValue={current?.[area] ?? 1}
                >
                  {SCALE.map((value) => (
                    <option key={value} value={value}>
                      {value} -{' '}
                      {
                        (area === 'likelihood'
                          ? likelihoodWords
                          : consequenceWords)[value - 1]
                      }
                    </option>
                  ))}
                </select>
              </div>
            ))}
            <div className="sm:col-span-3">
              <Label htmlFor={`${prefix}-note`}>
                Basis for the scores of {asset.name}
              </Label>
              <Textarea
                id={`${prefix}-note`}
                name="note"
                maxLength={1000}
                defaultValue={current?.note ?? ''}
              />
            </div>
            <Button disabled={busy}>Save assessment of {asset.name}</Button>
          </form>
        )}
        <p className="text-xs text-muted-foreground">
          Risk is the worst consequence times the likelihood. Class A is a risk
          of 15 and above (high priority), B 8 to 14 (medium), C below 8 (low).
        </p>
      </div>
    </details>
  );
}

function AssetList({
  label,
  items,
  total,
  truncated,
}: {
  label: string;
  items: CriticalityReportAsset[];
  total: number;
  truncated: boolean;
}) {
  return (
    <section aria-label={label} className="space-y-1">
      <h3 className="font-medium">
        {label} ({total})
      </h3>
      {items.length ? (
        <ul className="space-y-1 text-sm">
          {items.map((item) => (
            <li key={item.assetId} className="break-words">
              {item.name} ({item.equipmentType})
              {item.riskScore !== null &&
                `: risk ${item.riskScore}, consequence ${item.consequence} × likelihood ${item.likelihood}`}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">None.</p>
      )}
      {truncated && (
        <p className="text-xs text-muted-foreground">
          Showing the {items.length} highest. Filter assets by class through the
          API for the rest.
        </p>
      )}
    </section>
  );
}

/** The workspace's risk matrix and its assets by class. */
export function CriticalitySection({
  report,
}: {
  report: CriticalityReport | null;
}) {
  if (!report) return null;
  const rows = [...SCALE].reverse();
  // An empty grid says nothing, and the workspace already shows other tables.
  const assessed = report.classes.some((group) => group.assets > 0);
  const cell = (likelihood: number, consequence: number) =>
    report.matrix.find(
      (item) =>
        item.likelihood === likelihood && item.consequence === consequence
    )!;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Asset criticality</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Assets in service by the worst consequence of a failure and how likely
          one is. Planners assess each asset in the asset registry.
        </p>
        {assessed ? (
          <div className="overflow-x-auto">
            <table className="text-center text-sm">
              <caption className="py-2 text-left">
                Risk matrix: assets by likelihood and consequence
              </caption>
              <thead>
                <tr>
                  <td />
                  {SCALE.map((consequence) => (
                    <th key={consequence} scope="col" className="px-2">
                      Consequence {consequence}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((likelihood) => (
                  <tr key={likelihood}>
                    <th scope="row" className="px-2 text-left">
                      Likelihood {likelihood}
                    </th>
                    {SCALE.map((consequence) => {
                      const value = cell(likelihood, consequence);
                      return (
                        <td
                          key={consequence}
                          className={`border p-2 ${classStyles[value.riskClass]}`}
                        >
                          {value.assets}
                          <span className="sr-only">
                            {' '}
                            {value.assets === 1 ? 'asset' : 'assets'}, class{' '}
                            {value.riskClass}
                          </span>
                          <span aria-hidden="true" className="block text-xs">
                            {value.riskClass}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm">
            No asset is assessed yet, so the risk matrix is empty.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {report.classes.map((group) => (
            <AssetList
              key={group.riskClass}
              label={`Class ${group.riskClass}: ${classRanges[group.riskClass]}, ${classPriority[group.riskClass]} priority`}
              items={group.items}
              total={group.assets}
              truncated={group.truncated}
            />
          ))}
          <AssetList
            label="Not assessed"
            items={report.unassessed.items}
            total={report.unassessed.assets}
            truncated={report.unassessed.truncated}
          />
        </div>
      </CardContent>
    </Card>
  );
}
