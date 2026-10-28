'use client';
import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { apiRequest } from '@/lib/api-client';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  saveAnalysis,
  HISTORY_EVENT,
  type AnalysisDraft,
} from '@/lib/analysis-history';
export function SaveAnalysis({ draft }: { draft: AnalysisDraft }) {
  const id = useId();
  const [title, setTitle] = useState(draft.title);
  const [destination, setDestination] = useState('browser');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const identity = JSON.stringify(draft);
  const previous = useRef(identity);
  useEffect(() => {
    if (previous.current !== identity) {
      setSaved(false);
      setError('');
      setTitle(draft.title);
      previous.current = identity;
    }
  }, [identity, draft.title]);
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label htmlFor={id + '-destination'}>Save destination</Label>
      <select
        id={id + '-destination'}
        className="w-full rounded-md border bg-background p-2 text-sm"
        value={destination}
        disabled={saved || busy}
        onChange={(event) => setDestination(event.target.value)}
      >
        <option value="browser">This browser only</option>
        <option value="server">My server account (sign-in required)</option>
      </select>
      <Label htmlFor={id}>Report title</Label>
      <Input
        id={id}
        value={title}
        maxLength={120}
        disabled={saved}
        onChange={(event) => setTitle(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={saved || busy || !title.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              if (destination === 'server')
                await apiRequest('/reports', {
                  method: 'POST',
                  body: JSON.stringify({ ...draft, title }),
                });
              else saveAnalysis(window.localStorage, { ...draft, title });
              window.dispatchEvent(new Event(HISTORY_EVENT));
              setSaved(true);
              setError('');
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Unable to save report.'
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {saved ? 'Saved to reports' : 'Save to reports'}
        </Button>
        <Link
          href={
            destination === 'server'
              ? '/dashboard/workspace'
              : '/dashboard/reporting'
          }
          className="text-sm underline"
        >
          View saved reports
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        {destination === 'browser'
          ? 'Saves in this browser only; the newest 200 reports are retained.'
          : 'Saves a private summary in your server account. Open Server workspace to review it.'}{' '}
        Media and raw sensor inputs are not saved.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="sr-only">
          Analysis saved to browser reports.
        </p>
      )}
    </div>
  );
}
