'use client';
import { useEffect, useState } from 'react';
import {
  HEALTH_BANDS,
  type HealthBand,
  type HealthTrend,
} from '@/lib/asset-health';
import { apiRequest } from '@/lib/api-client';
import type { AssetHealth, FleetHealth } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ClassBadge } from './criticality';

/** Assets the workspace card lists, worst first. */
export const WORST_ASSETS_SHOWN = 5;

const bandStyles: Record<HealthBand, string> = {
  good: 'border',
  watch: 'border border-primary text-primary',
  poor: 'border border-destructive text-destructive',
  critical: 'bg-destructive text-destructive-foreground',
};

export function HealthBadge({
  score,
  band,
}: {
  score: number;
  band: HealthBand;
}) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${bandStyles[band]}`}
    >
      <span className="sr-only">Health </span>
      {score} {band}
    </span>
  );
}

/** How the index moved over the trend window, in one sentence. */
export function trendText(trend: HealthTrend | null) {
  if (!trend) return 'Registered within 30 days, so no trend yet.';
  const change = trend.change > 0 ? `+${trend.change}` : String(trend.change);
  const direction =
    trend.direction.charAt(0).toUpperCase() + trend.direction.slice(1);
  return `${direction}: ${change} over 30 days (was ${trend.previousScore}).`;
}

const when = (value: string) => new Date(value).toLocaleString();

/** The health index of one asset with every component, loaded when shown. */
export function AssetHealthPanel({
  assetId,
  assetName,
}: {
  assetId: string;
  assetName: string;
}) {
  const [health, setHealth] = useState<AssetHealth | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    apiRequest<AssetHealth>(`/assets/${assetId}/health`)
      .then((result) => {
        if (active) setHealth(result);
      })
      .catch((cause) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : 'The health index could not be loaded.'
          );
      });
    return () => {
      active = false;
    };
  }, [assetId]);
  return (
    <section
      id={'health-' + assetId}
      aria-label={'Health of ' + assetName}
      className="mt-2 space-y-3 rounded border p-3 text-sm"
    >
      {!health && !error && <p role="status">Calculating health...</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {health && (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Health index</span>
            <HealthBadge score={health.score} band={health.band} />
            <span>{trendText(health.trend)}</span>
          </p>
          {health.cappedBy && (
            <p className="text-destructive">{health.cappedBy}</p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <caption className="sr-only">
                Health components of {assetName}
              </caption>
              <thead>
                <tr className="border-b">
                  <th scope="col" className="py-1 pr-3">
                    Component
                  </th>
                  <th scope="col" className="py-1 pr-3">
                    Score
                  </th>
                  <th scope="col" className="py-1 pr-3">
                    Weight
                  </th>
                  <th scope="col" className="py-1 pr-3">
                    Points
                  </th>
                  <th scope="col" className="py-1">
                    Why
                  </th>
                </tr>
              </thead>
              <tbody>
                {health.components.map((component) => (
                  <tr key={component.key} className="border-b align-top">
                    <th scope="row" className="py-1 pr-3 font-normal">
                      {component.label}
                    </th>
                    <td className="py-1 pr-3">
                      {component.applies ? component.value : 'Not scored'}
                    </td>
                    <td className="py-1 pr-3">
                      {component.applies
                        ? `${component.effectiveWeight}%`
                        : `0% (of ${component.weight}%)`}
                    </td>
                    <td className="py-1 pr-3">{component.contribution}</td>
                    <td className="py-1">{component.driver}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            As of {when(health.asOf)}, compared with {when(health.comparedWith)}
            . Components without data are not scored and their weight is shared
            among the others. The index summarizes saved records; it does not
            establish machine safety.
          </p>
        </>
      )}
    </section>
  );
}

/** The assets in service with the lowest health, and how the fleet spreads over the bands. */
export function WorstAssetsCard({
  health,
  busy,
  onRefresh,
}: {
  health: FleetHealth | null;
  busy: boolean;
  onRefresh: () => void;
}) {
  const worst = health?.items.slice(0, WORST_ASSETS_SHOWN) ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Worst assets</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!health && <p role="status">Ranking assets by health...</p>}
        {health && (
          <p>
            {HEALTH_BANDS.map(
              ({ band }) => `${health.bands[band]} ${band}`
            ).join(', ')}{' '}
            across {health.total} asset{health.total === 1 ? '' : 's'} in
            service.
          </p>
        )}
        {health && !worst.length && <p>No assets in service to rank.</p>}
        {worst.length > 0 && (
          <ol aria-label="Lowest health first" className="space-y-2">
            {worst.map((item) => (
              <li
                key={item.asset.id}
                className="flex flex-wrap items-center gap-2 rounded border p-3 text-sm"
              >
                <HealthBadge score={item.score} band={item.band} />
                <span className="font-medium">{item.asset.name}</span>
                <ClassBadge
                  riskClass={item.asset.criticality?.riskClass ?? null}
                />
                <span className="min-w-0 flex-1 break-words text-muted-foreground">
                  {item.mainDriver?.driver ?? 'Nothing calls for attention.'}{' '}
                  {trendText(item.trend)}
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={busy} onClick={onRefresh}>
            Refresh health
          </Button>
          {health && (
            <p className="text-xs text-muted-foreground">
              As of {when(health.asOf)}. Health is calculated on request from
              alerts, telemetry and work orders, and the class beside it is the
              asset&apos;s criticality; show an asset&apos;s health in the
              registry for its breakdown.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
