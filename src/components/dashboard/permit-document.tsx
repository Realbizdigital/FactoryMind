'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiRequest, BackendRequestError } from '@/lib/api-client';
import type {
  IsolationStepName,
  Permit,
  PermitIsolation,
} from '@/server/operations';
import { Button } from '@/components/ui/button';
import { energyLabels } from './workspace/isolation';
const when = (time: string) => new Date(time).toLocaleString();
const STEPS: IsolationStepName[] = ['applied', 'verified', 'removed'];
const SIGN_OFFS = [
  'Issued by (permit issuer)',
  'Accepted by (person in charge of the work)',
  'Work complete, equipment handed back',
  'Permit closed by',
];

function status(permit: Permit) {
  if (permit.status === 'issued')
    return permit.isolated
      ? 'In force, every point isolated'
      : 'In force, isolation not complete: do not start work';
  const closed = `${permit.status === 'closed' ? 'Closed' : 'Cancelled'} by ${permit.closedByName} at ${when(permit.closedAt!)}`;
  return permit.restored
    ? closed
    : `${closed}, with isolations not recorded as removed`;
}

/** A recorded step, or a blank for a name, signature and time written on paper. */
function StepCell({
  point,
  step,
}: {
  point: PermitIsolation;
  step: IsolationStepName;
}) {
  const record = point[step];
  return (
    <td className="border p-2 align-top">
      {record ? (
        <>
          {record.by}, <time dateTime={record.at}>{when(record.at)}</time>
          <br />
          <span className="text-xs text-muted-foreground">
            recorded by {record.recordedBy}
          </span>
        </>
      ) : (
        <>
          <span className="sr-only">Not recorded</span>
          <span aria-hidden="true" className="block h-10" />
        </>
      )}
    </td>
  );
}

/**
 * A permit to work laid out for printing: the equipment and work, each isolation point
 * with what has been recorded against it and blanks for what has not, and blanks for the
 * signatures a site's paper permit carries.
 */
export function PermitDocument({ id }: { id: string }) {
  const [permit, setPermit] = useState<Permit | null>(null);
  const [error, setError] = useState<{ message: string; signIn: boolean }>();
  useEffect(() => {
    let active = true;
    apiRequest<Permit>('/permits/' + encodeURIComponent(id))
      .then((found) => {
        if (active) setPermit(found);
      })
      .catch((cause) => {
        if (active)
          setError({
            message:
              cause instanceof Error
                ? cause.message
                : 'The permit could not be loaded.',
            signIn:
              cause instanceof BackendRequestError && cause.status === 401,
          });
      });
    return () => {
      active = false;
    };
  }, [id]);
  if (error)
    return (
      <main className="mx-auto max-w-3xl space-y-3 p-6">
        <h1 className="text-2xl font-bold">Permit to work</h1>
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
        {error.signIn && (
          <Link href="/dashboard/account" className="underline">
            Sign in to open the permit
          </Link>
        )}
      </main>
    );
  if (!permit)
    return (
      <main className="mx-auto max-w-3xl p-6">
        <p role="status">Loading the permit...</p>
      </main>
    );
  return (
    <main className="mx-auto max-w-5xl space-y-6 bg-background p-6 text-sm print:max-w-none print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Permit to work {permit.number}</h1>
          <p>{status(permit)}</p>
        </div>
        <Button className="print:hidden" onClick={() => window.print()}>
          Print permit
        </Button>
      </header>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
        <dt className="font-medium">Equipment</dt>
        <dd>
          {permit.assetName}
          {permit.riskClass &&
            `, criticality class ${permit.riskClass} when issued`}
        </dd>
        <dt className="font-medium">Work</dt>
        <dd>{permit.workOrderTitle}</dd>
        <dt className="font-medium">Issued</dt>
        <dd>
          {permit.issuedByName},{' '}
          <time dateTime={permit.issuedAt}>{when(permit.issuedAt)}</time>
        </dd>
        <dt className="font-medium">Procedure</dt>
        <dd>
          Version {permit.procedureVersion}, {permit.isolations.length}{' '}
          isolation point{permit.isolations.length === 1 ? '' : 's'}
        </dd>
        {permit.note && (
          <>
            <dt className="font-medium">Note</dt>
            <dd className="break-words">{permit.note}</dd>
          </>
        )}
      </dl>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <caption className="py-2 text-left font-medium">
            Isolation points, applied in order and removed in reverse
          </caption>
          <thead>
            <tr>
              <th scope="col" className="border p-2">
                Point
              </th>
              <th scope="col" className="border p-2">
                Isolate
              </th>
              <th scope="col" className="border p-2">
                Verify
              </th>
              {STEPS.map((step) => (
                <th key={step} scope="col" className="border p-2 capitalize">
                  {step}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {permit.isolations.map((point) => (
              <tr key={point.position}>
                <th
                  scope="row"
                  className="border p-2 text-left align-top font-normal"
                >
                  {point.position}. {energyLabels[point.energyType]}
                  <br />
                  {point.location}
                </th>
                <td className="border p-2 align-top">{point.method}</td>
                <td className="border p-2 align-top">{point.verification}</td>
                {STEPS.map((step) => (
                  <StepCell key={step} point={point} step={step} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <table className="w-full border-collapse text-left">
        <caption className="py-2 text-left font-medium">Signatures</caption>
        <thead>
          <tr>
            <th scope="col" className="border p-2">
              Sign-off
            </th>
            <th scope="col" className="border p-2">
              Name
            </th>
            <th scope="col" className="border p-2">
              Signature
            </th>
            <th scope="col" className="border p-2">
              Date and time
            </th>
          </tr>
        </thead>
        <tbody>
          {SIGN_OFFS.map((label) => (
            <tr key={label}>
              <th scope="row" className="border p-2 text-left font-normal">
                {label}
              </th>
              <td className="h-12 border p-2" />
              <td className="h-12 border p-2" />
              <td className="h-12 border p-2" />
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        Printed from FactoryMind with the isolation recorded so far. This page
        does not lock anything: the locks and tags on the equipment, and the
        people who check them, keep it safe.
      </p>
    </main>
  );
}
