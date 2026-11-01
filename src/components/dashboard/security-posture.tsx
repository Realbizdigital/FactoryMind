'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import type { PostureReport, Severity } from '@/server/security-posture';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const severityLabels: Record<Severity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};
const severityStyles: Record<Severity, string> = {
  critical: 'bg-destructive text-destructive-foreground',
  high: 'bg-destructive text-destructive-foreground',
  medium: 'border border-destructive text-destructive',
  low: 'border',
};
const reason = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : 'The security posture could not be checked.';

/** What to fix in the active workspace, ranked, for its owner and admins. */
export function SecurityPosture() {
  const [report, setReport] = useState<PostureReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const load = useCallback(
    () =>
      apiRequest<PostureReport>('/account/security-posture').then(setReport),
    []
  );
  useEffect(() => {
    load().catch((cause) => setError(reason(cause)));
  }, [load]);
  const refresh = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await load();
      setMessage('Security posture checked again.');
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Security posture</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {report ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <p className="text-3xl font-bold">Grade {report.grade}</p>
              <p>Score {report.score} of 100</p>
              <p className="text-sm text-muted-foreground">
                {report.passed.length} of{' '}
                {report.passed.length + report.findings.length} checks passed,{' '}
                {new Date(report.checkedAt).toLocaleString()}
              </p>
            </div>
            {report.findings.length ? (
              <ol aria-label="Security findings" className="space-y-3">
                {report.findings.map((finding) => (
                  <li
                    key={finding.id}
                    className="space-y-1 rounded border p-3 text-sm"
                  >
                    <h3 className="flex flex-wrap items-center gap-2 font-medium">
                      <span
                        className={
                          'rounded px-2 py-0.5 text-xs font-semibold ' +
                          severityStyles[finding.severity]
                        }
                      >
                        {severityLabels[finding.severity]}
                        <span className="sr-only">:</span>
                      </span>{' '}
                      {finding.title}
                    </h3>
                    <p className="break-words">{finding.detail}</p>
                    <p className="break-words">
                      <span className="font-medium">Fix: </span>
                      {finding.remediation}
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p>Every check passed. Nothing needs fixing.</p>
            )}
          </>
        ) : (
          !error && <p>Checking security posture...</p>
        )}
        <Button variant="outline" disabled={busy} onClick={refresh}>
          Refresh security posture
        </Button>
      </CardContent>
    </Card>
  );
}
