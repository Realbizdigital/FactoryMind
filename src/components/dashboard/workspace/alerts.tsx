'use client';
import { apiRequest } from '@/lib/api-client';
import type { Alert, AlertRule, Asset } from '@/server/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Perform } from './types';
const selectClass = 'w-full rounded-md border bg-background p-2 text-sm';
const symbols: Record<AlertRule['operator'], string> = {
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
};
export function AlertsSection({
  assets,
  rules,
  alerts,
  busy,
  perform,
}: {
  assets: Asset[];
  rules: AlertRule[];
  alerts: Alert[];
  busy: boolean;
  perform: Perform;
}) {
  const assetName = (id: string) =>
    assets.find((asset) => asset.id === id)?.name ?? 'Unlisted asset';
  const patchRule = (rule: AlertRule, change: Partial<AlertRule>) =>
    perform(
      () =>
        apiRequest(`/alert-rules/${rule.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...change, version: rule.version }),
        }),
      'Alert rule updated.'
    );
  const setStatus = (alert: Alert, status: Alert['status']) =>
    perform(
      () =>
        apiRequest(`/alerts/${alert.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status, version: alert.version }),
        }),
      status === 'resolved' ? 'Alert resolved.' : 'Alert updated.'
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Condition monitoring alerts</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm text-muted-foreground">
          Rules compare newly stored telemetry with thresholds you set. Alerts
          record breaches; they do not notify anyone or act on equipment.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void perform(async () => {
              await apiRequest('/alert-rules', {
                method: 'POST',
                body: JSON.stringify({
                  assetId: data.get('assetId'),
                  name: data.get('name'),
                  metric: data.get('metric'),
                  operator: data.get('operator'),
                  threshold: Number(data.get('threshold')),
                  severity: data.get('severity'),
                  createWorkOrder: data.get('createWorkOrder') === 'on',
                }),
              });
              form.reset();
            }, 'Alert rule created.');
          }}
        >
          <div>
            <Label htmlFor="rule-asset">Monitored asset</Label>
            <select
              id="rule-asset"
              name="assetId"
              required
              className={selectClass}
            >
              <option value="">Choose an asset</option>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="rule-name">Rule name</Label>
            <Input id="rule-name" name="name" required maxLength={120} />
          </div>
          <div>
            <Label htmlFor="rule-metric">Reading key</Label>
            <Input
              id="rule-metric"
              name="metric"
              required
              maxLength={64}
              placeholder="temperature_celsius"
            />
          </div>
          <div>
            <Label htmlFor="rule-operator">Condition</Label>
            <select
              id="rule-operator"
              name="operator"
              className={selectClass}
              defaultValue="gt"
            >
              <option value="gt">greater than</option>
              <option value="gte">at least</option>
              <option value="lt">less than</option>
              <option value="lte">at most</option>
            </select>
          </div>
          <div>
            <Label htmlFor="rule-threshold">Threshold</Label>
            <Input
              id="rule-threshold"
              name="threshold"
              type="number"
              step="any"
              required
            />
          </div>
          <div>
            <Label htmlFor="rule-severity">Severity</Label>
            <select
              id="rule-severity"
              name="severity"
              className={selectClass}
              defaultValue="warning"
            >
              <option value="warning">warning</option>
              <option value="critical">critical</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="createWorkOrder" />
            Open a work order when an alert opens
          </label>
          <Button disabled={busy || !assets.length}>Create alert rule</Button>
        </form>
        <section aria-labelledby="active-alerts-heading" className="space-y-2">
          <h3 id="active-alerts-heading" className="font-semibold">
            Active alerts
          </h3>
          <ul className="space-y-2">
            {alerts.map((alert) => (
              <li key={alert.id} className="space-y-2 rounded border p-3">
                <p className="font-medium">
                  <span
                    className={
                      alert.severity === 'critical'
                        ? 'text-destructive'
                        : undefined
                    }
                  >
                    {alert.severity}
                  </span>{' '}
                  - {alert.ruleName} on {assetName(alert.assetId)} (
                  {alert.status})
                </p>
                <p className="text-sm">
                  {alert.metric} {symbols[alert.operator]} {alert.threshold}:
                  last {alert.lastValue}, peak {alert.peakValue},{' '}
                  {alert.occurrences} breaching sample
                  {alert.occurrences === 1 ? '' : 's'}
                </p>
                <p className="text-sm text-muted-foreground">
                  Last breach{' '}
                  <time dateTime={alert.lastSeenAt}>
                    {new Date(alert.lastSeenAt).toLocaleString()}
                  </time>
                  {alert.clearedAt
                    ? '. A newer reading is back within the threshold.'
                    : '.'}
                  {alert.workOrderId ? ' A work order was opened.' : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  {alert.status === 'open' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setStatus(alert, 'acknowledged')}
                    >
                      Acknowledge
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setStatus(alert, 'open')}
                    >
                      Mark unacknowledged
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setStatus(alert, 'resolved')}
                  >
                    Resolve
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {!alerts.length && <p>No active alerts.</p>}
        </section>
        <section aria-labelledby="alert-rules-heading" className="space-y-2">
          <h3 id="alert-rules-heading" className="font-semibold">
            Alert rules
          </h3>
          <ul className="space-y-2">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex flex-wrap items-center gap-3 rounded border p-3"
              >
                <span className="min-w-0 flex-1 break-words text-sm">
                  {rule.name}: {rule.metric} {symbols[rule.operator]}{' '}
                  {rule.threshold} on {assetName(rule.assetId)} ({rule.severity}
                  {rule.createWorkOrder ? ', opens work orders' : ''})
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => patchRule(rule, { enabled: !rule.enabled })}
                >
                  {rule.enabled ? 'Disable' : 'Enable'} {rule.name}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    perform(
                      () =>
                        apiRequest(`/alert-rules/${rule.id}`, {
                          method: 'DELETE',
                          body: JSON.stringify({ version: rule.version }),
                        }),
                      'Alert rule deleted. Its active alert was resolved.'
                    )
                  }
                >
                  Delete {rule.name}
                </Button>
              </li>
            ))}
          </ul>
          {!rules.length && <p>No alert rules yet.</p>}
        </section>
      </CardContent>
    </Card>
  );
}
