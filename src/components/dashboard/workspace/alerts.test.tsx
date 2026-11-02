import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AlertsSection } from './alerts';
import { apiRequest } from '@/lib/api-client';
import type { Alert, AlertRule, Asset } from '@/server/operations';
vi.mock('@/lib/api-client', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const asset: Asset = {
  id: 'asset-one',
  parentId: null,
  name: 'Compressor A',
  equipmentType: 'Compressor',
  location: '',
  status: 'active',
  criticality: null,
  version: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const rule: AlertRule = {
  id: 'rule-one',
  assetId: asset.id,
  name: 'Hot bearing',
  metric: 'temperature',
  operator: 'gte',
  threshold: 80,
  severity: 'critical',
  enabled: true,
  createWorkOrder: true,
  version: 4,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const alert: Alert = {
  id: 'alert-one',
  ruleId: rule.id,
  assetId: asset.id,
  workOrderId: 'order-one',
  ruleName: rule.name,
  metric: 'temperature',
  operator: 'gte',
  threshold: 80,
  severity: 'critical',
  status: 'open',
  firstValue: 82,
  lastValue: 85,
  peakValue: 91,
  occurrences: 3,
  firstSeenAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T01:00:00.000Z',
  clearedAt: '2026-01-01T02:00:00.000Z',
  acknowledgedAt: null,
  resolvedAt: null,
  version: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T02:00:00.000Z',
};
const perform = async (run: () => Promise<unknown>) => {
  await run();
};
function renderSection(alerts: Alert[] = [alert], rules = [rule]) {
  render(
    <AlertsSection
      assets={[asset]}
      rules={rules}
      alerts={alerts}
      busy={false}
      perform={perform}
    />
  );
}
it('creates a rule from the entered condition and work-order choice', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  renderSection([], []);
  expect(screen.getByText('No active alerts.')).toBeInTheDocument();
  expect(screen.getByText('No alert rules yet.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Monitored asset'), {
    target: { value: asset.id },
  });
  fireEvent.change(screen.getByLabelText('Rule name'), {
    target: { value: 'Low oil' },
  });
  fireEvent.change(screen.getByLabelText('Reading key'), {
    target: { value: 'oil_bar' },
  });
  fireEvent.change(screen.getByLabelText('Condition'), {
    target: { value: 'lt' },
  });
  fireEvent.change(screen.getByLabelText('Threshold'), {
    target: { value: '1.5' },
  });
  fireEvent.change(screen.getByLabelText('Severity'), {
    target: { value: 'critical' },
  });
  fireEvent.click(
    screen.getByLabelText('Open a work order when an alert opens')
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create alert rule' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alert-rules', {
      method: 'POST',
      body: JSON.stringify({
        assetId: asset.id,
        name: 'Low oil',
        metric: 'oil_bar',
        operator: 'lt',
        threshold: 1.5,
        severity: 'critical',
        createWorkOrder: true,
      }),
    })
  );
});
it('describes active alerts and sends lifecycle changes with their version', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  renderSection();
  expect(
    screen.getByText(/temperature ≥ 80: last 85, peak 91, 3 breaching samples/)
  ).toBeInTheDocument();
  expect(
    screen.getByText(/back within the threshold\. A work order was opened\./)
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alerts/alert-one', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'acknowledged', version: 2 }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alerts/alert-one', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'resolved', version: 2 }),
    })
  );
});
it('lets acknowledged alerts return to open', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  renderSection([
    { ...alert, status: 'acknowledged', clearedAt: null, workOrderId: null },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Mark unacknowledged' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alerts/alert-one', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'open', version: 2 }),
    })
  );
});
it('toggles and deletes rules using their current version', async () => {
  vi.mocked(apiRequest).mockResolvedValue({});
  renderSection(
    [],
    [
      rule,
      {
        ...rule,
        id: 'rule-two',
        name: 'Paused',
        enabled: false,
        assetId: 'gone',
      },
    ]
  );
  expect(screen.getByText(/on Unlisted asset/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Disable Hot bearing' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alert-rules/rule-one', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false, version: 4 }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Enable Paused' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alert-rules/rule-two', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: true, version: 4 }),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete Hot bearing' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith('/alert-rules/rule-one', {
      method: 'DELETE',
      body: JSON.stringify({ version: 4 }),
    })
  );
});
