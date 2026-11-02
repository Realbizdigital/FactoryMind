'use client';
import { useCallback, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { Asset, WorkOrder, WorkRequest } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
import { suggestedPriority } from './criticality';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const urgencyLabels: Record<WorkRequest['urgency'], string> = {
  low: 'Low',
  normal: 'Normal',
  urgent: 'Urgent',
};
const HISTORY_LIMIT = 50;
const when = (value: string) => (
  <time dateTime={value}>{new Date(value).toLocaleString()}</time>
);
type Accepted = { workRequest: WorkRequest; workOrder: WorkOrder };

/**
 * The maintenance intake: anyone in the workspace reports a problem, and people who may
 * edit work orders accept it into one or decline it with a reason.
 */
export function WorkRequestsSection({
  assets,
  requests,
  canTriage,
  busy,
  perform,
}: {
  assets: Asset[];
  /** Open requests, most urgent first. */
  requests: WorkRequest[];
  canTriage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const assetName = (id: string | null) =>
    id ? assets.find((asset) => asset.id === id)?.name : undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Work requests</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <ReportForm assets={assets} busy={busy} perform={perform} />
        <h3 className="font-semibold">Waiting for triage</h3>
        {!canTriage && (
          <p className="text-sm text-muted-foreground">
            Follow your reports here. Technicians, planners and admins accept
            them into work orders or decline them with a reason.
          </p>
        )}
        {requests.length ? (
          <ul className="space-y-2">
            {requests.map((request) => (
              <li key={request.id}>
                <OpenRequest
                  request={request}
                  assetName={assetName(request.assetId)}
                  suggestion={suggestedPriority(request, assets)}
                  canTriage={canTriage}
                  busy={busy}
                  perform={perform}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No requests are waiting for triage.</p>
        )}
        <RequestHistory assetName={assetName} />
      </CardContent>
    </Card>
  );
}

function ReportForm({
  assets,
  busy,
  perform,
}: {
  assets: Asset[];
  busy: boolean;
  perform: Perform;
}) {
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void perform(
          async () => {
            const request = await apiRequest<WorkRequest>('/work-requests', {
              method: 'POST',
              body: JSON.stringify({
                title: data.get('title'),
                assetId: data.get('assetId') || null,
                description: data.get('description'),
                location: data.get('location'),
                urgency: data.get('urgency'),
              }),
            });
            form.reset();
            return request;
          },
          (result) =>
            `Reported as ${(result as WorkRequest).number}. It is waiting for triage.`
        );
      }}
    >
      <h3 className="font-semibold sm:col-span-2">Report a problem</h3>
      <div>
        <Label htmlFor="request-title">Problem in a few words</Label>
        <Input id="request-title" name="title" required maxLength={160} />
      </div>
      <div>
        <Label htmlFor="request-asset">Equipment with the problem</Label>
        <select id="request-asset" name="assetId" className={selectClass}>
          <option value="">Not sure or not equipment</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="request-location">Where it is</Label>
        <Input id="request-location" name="location" maxLength={150} />
      </div>
      <div>
        <Label htmlFor="request-urgency">How urgent</Label>
        <select
          id="request-urgency"
          name="urgency"
          className={selectClass}
          defaultValue="normal"
        >
          <option value="low">Low: when convenient</option>
          <option value="normal">Normal</option>
          <option value="urgent">Urgent: unsafe or stopping production</option>
        </select>
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="request-description">What you noticed</Label>
        <Textarea
          id="request-description"
          name="description"
          maxLength={2000}
        />
      </div>
      <Button disabled={busy}>Report problem</Button>
    </form>
  );
}

function OpenRequest({
  request,
  assetName,
  suggestion,
  canTriage,
  busy,
  perform,
}: {
  request: WorkRequest;
  assetName: string | undefined;
  /** The priority the server gives the work unless the triager picks another. */
  suggestion: string;
  canTriage: boolean;
  busy: boolean;
  perform: Perform;
}) {
  const decide = (path: 'accept' | 'decline', body: object) =>
    apiRequest<Accepted | WorkRequest>(`/work-requests/${request.id}/${path}`, {
      method: 'POST',
      body: JSON.stringify({ ...body, version: request.version }),
    });
  return (
    <div className="space-y-2 rounded border p-3 text-sm">
      <p className="break-words font-medium">
        {request.number}: {request.title}
      </p>
      <p>
        {[
          `${urgencyLabels[request.urgency]} urgency`,
          assetName,
          request.location,
        ]
          .filter(Boolean)
          .join(' - ')}
      </p>
      {request.description && (
        <p className="whitespace-pre-line break-words text-muted-foreground">
          {request.description}
        </p>
      )}
      <p className="text-muted-foreground">
        Reported by {request.requestedByName}
        {request.requestedVia === 'api_token'
          ? ' through an API token'
          : ''} on {when(request.createdAt)}
      </p>
      {canTriage && (
        <div className="grid gap-3 sm:grid-cols-2">
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const priority = new FormData(event.currentTarget).get(
                'priority'
              );
              void perform(
                () => decide('accept', { priority }),
                (result) =>
                  `${request.number} accepted as a ${(result as Accepted).workOrder.priority} priority work order.`
              );
            }}
          >
            <Label htmlFor={`request-priority-${request.id}`}>
              Work order priority for {request.number}
            </Label>
            <select
              id={`request-priority-${request.id}`}
              name="priority"
              className={selectClass}
              defaultValue={suggestion}
            >
              {['low', 'medium', 'high', 'critical'].map((priority) => (
                <option key={priority}>{priority}</option>
              ))}
            </select>
            <Button size="sm" disabled={busy}>
              Accept {request.number}
            </Button>
          </form>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const reason = new FormData(event.currentTarget).get('reason');
              void perform(
                () => decide('decline', { reason }),
                `${request.number} declined.`
              );
            }}
          >
            <Label htmlFor={`request-reason-${request.id}`}>
              Reason to decline {request.number}
            </Label>
            <Input
              id={`request-reason-${request.id}`}
              name="reason"
              required
              maxLength={1000}
            />
            <Button size="sm" variant="outline" disabled={busy}>
              Decline {request.number}
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}

/** Decided requests, loaded each time the list is opened so it follows new decisions. */
function RequestHistory({
  assetName,
}: {
  assetName: (id: string | null) => string | undefined;
}) {
  const [items, setItems] = useState<WorkRequest[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const page = await apiRequest<{ items: WorkRequest[] }>(
        `/work-requests?status=decided&limit=${HISTORY_LIMIT}`
      );
      setItems(page.items);
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The decided requests could not be loaded.'
      );
    }
  }, []);
  return (
    <details
      className="rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary className="cursor-pointer">
        Accepted and declined requests (newest {HISTORY_LIMIT})
      </summary>
      <div className="mt-3 space-y-2">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {items &&
          (items.length ? (
            <ul className="space-y-2">
              {items.map((request) => (
                <li key={request.id} className="break-words">
                  <p className="font-medium">
                    {request.number}: {request.title}
                    {assetName(request.assetId)
                      ? ` (${assetName(request.assetId)})`
                      : ''}
                  </p>
                  <p>
                    Reported by {request.requestedByName}.{' '}
                    {request.status === 'accepted'
                      ? 'Accepted into a work order'
                      : 'Declined'}{' '}
                    by {request.decidedByName} on {when(request.decidedAt!)}
                    {request.decisionNote ? `: ${request.decisionNote}` : '.'}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p>No requests have been accepted or declined yet.</p>
          ))}
      </div>
    </details>
  );
}
