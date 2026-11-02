'use client';
import type { Asset, Permit } from '@/server/operations';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { isolatedPoints, PrintLink, when } from './shared';

/** The equipment isolated for work right now, across the workspace. */
export function PermitsInForceSection({ permits }: { permits: Permit[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Permits in force</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Equipment handed over for work under a permit. These records support
          your lockout/tagout practice; they do not lock anything.
        </p>
        {permits.length ? (
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left">Permits in force</caption>
            <thead>
              <tr>
                <th scope="col">Permit</th>
                <th scope="col">Asset</th>
                <th scope="col">Criticality</th>
                <th scope="col">Work order</th>
                <th scope="col">Issued</th>
                <th scope="col">Isolation</th>
              </tr>
            </thead>
            <tbody>
              {permits.map((permit) => (
                <tr key={permit.id} className="border-t">
                  <th scope="row" className="py-2 font-normal">
                    <PrintLink permit={permit} label={permit.number} />
                  </th>
                  <td>{permit.assetName}</td>
                  <td>
                    {permit.riskClass
                      ? `Class ${permit.riskClass}`
                      : 'Not assessed'}
                  </td>
                  <td>{permit.workOrderTitle}</td>
                  <td>
                    {permit.issuedByName},{' '}
                    <time dateTime={permit.issuedAt}>
                      {when(permit.issuedAt)}
                    </time>
                  </td>
                  <td>
                    {isolatedPoints(permit)} of {permit.isolations.length}{' '}
                    isolated
                    {permit.isolated ? '' : ' - not safe to work'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>No permits in force.</p>
        )}
      </CardContent>
    </Card>
  );
}
