'use client';
import Link from 'next/link';
import type {
  EnergyType,
  IsolationStepName,
  Permit,
  PermitIsolation,
  WorkOrder,
} from '@/server/operations';

export const when = (time: string) => new Date(time).toLocaleString();

export const energyLabels: Record<EnergyType, string> = {
  electrical: 'Electrical',
  pneumatic: 'Pneumatic',
  hydraulic: 'Hydraulic',
  thermal: 'Thermal',
  chemical: 'Chemical',
  mechanical: 'Mechanical',
  gravity: 'Gravity',
};

/** Points isolated right now: applied and verified, and not yet removed. */
export const isolatedPoints = (permit: Permit) =>
  permit.isolations.filter((point) => point.verified && !point.removed).length;

/** The steps that can be recorded on a point now, following the procedure's order. */
export function nextSteps(
  permit: Permit,
  point: PermitIsolation
): IsolationStepName[] {
  if (!point.applied)
    return permit.isolations.every(
      (other) => other.position >= point.position || other.applied
    )
      ? ['applied']
      : [];
  if (point.removed) return [];
  const removable = permit.isolations.every(
    (other) =>
      other.position <= point.position || !other.applied || other.removed
  );
  return [
    ...(point.verified ? [] : (['verified'] as const)),
    ...(removable ? (['removed'] as const) : []),
  ];
}

/** Where a work order stands with its permit, in words. */
export function permitSummary(order: Pick<WorkOrder, 'status' | 'isolation'>) {
  const { required, permit } = order.isolation;
  if (permit?.status === 'issued')
    return `${permit.number} in force, ${
      permit.isolated
        ? 'isolated'
        : permit.restored
          ? 'not isolated'
          : 'partly isolated'
    }`;
  const ended = permit && `${permit.number} ${permit.status}`;
  if (required && order.status === 'open')
    return ended
      ? `needed before work starts; ${ended}`
      : 'needed before work starts, none issued';
  return ended ?? 'none issued';
}

/** The printable permit, in a new tab so the workspace stays where it was. */
export function PrintLink({
  permit,
  label,
}: {
  permit: Permit;
  label?: string;
}) {
  return (
    <Link
      href={`/permits/${permit.id}`}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
      {label ?? `Print ${permit.number}`}
    </Link>
  );
}
