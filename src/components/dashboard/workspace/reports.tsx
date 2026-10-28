'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, WorkOrder } from '@/server/operations';
import type { ServerReport } from '@/server/reports';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
export function ServerReportsSection({
  reports,
  busy,
  perform,
  onDelete,
}: {
  reports: ServerReport[];
  busy: boolean;
  perform: Perform;
  onDelete: (report: ServerReport) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server reports</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!reports.length && (
          <p>
            No reports saved to this account. Use the server destination on an
            analysis result or copy browser reports above.
          </p>
        )}
        {reports.map((report) => (
          <article key={report.id} className="space-y-2 rounded border p-3">
            <h3 className="font-medium">{report.title}</h3>
            <p className="text-xs">
              {report.kind} - {report.status} - version {report.version}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">
              {report.summary}
            </p>
            <div className="flex gap-3">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  perform(
                    () =>
                      apiRequest(`/reports/${report.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          status: report.status === 'new' ? 'reviewed' : 'new',
                          version: report.version,
                        }),
                      }),
                    'Report review status updated.'
                  )
                }
              >
                {report.status === 'new' ? 'Mark reviewed' : 'Reopen review'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onDelete(report)}
              >
                Delete server report
              </Button>
            </div>
          </article>
        ))}
      </CardContent>
    </Card>
  );
}
