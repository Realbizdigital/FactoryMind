'use client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export type Audit = {
  id: string;
  event: string;
  createdAt: string;
  actorName?: string | null;
};

/** The newest audit entries of the workspace, with who acted. */
export function AuditEventsCard({ events }: { events: Audit[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Latest audit events</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {events.map((event) => (
            <li key={event.id} className="break-words text-sm">
              <time dateTime={event.createdAt}>
                {new Date(event.createdAt).toLocaleString()}
              </time>{' '}
              - {event.event}
              {event.actorName ? ` by ${event.actorName}` : ''}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted-foreground">
          Audit entries identify account actions without storing passwords,
          session tokens, report text, or raw telemetry values.
        </p>
      </CardContent>
    </Card>
  );
}
